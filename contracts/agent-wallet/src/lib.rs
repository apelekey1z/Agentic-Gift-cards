//! Agent wallet: a Stellar smart account that an owner shares with AI agents.
//!
//! The owner key can do anything. Each agent key gets a spending policy:
//! one token, a per-payment cap, a daily cap, an allow-list of merchants and
//! an expiry time. `__check_auth` enforces the policy on-chain, so an agent
//! (or anyone who steals its key) can only make the payments the owner allowed.
#![no_std]

use soroban_sdk::{
    auth::{Context, CustomAccountInterface},
    contract, contracterror, contractevent, contractimpl, contracttype,
    crypto::Hash,
    symbol_short, Address, BytesN, Env, TryIntoVal, Vec,
};

/// One ed25519 signature over the authorization payload.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Signature {
    pub public_key: BytesN<32>,
    pub signature: BytesN<64>,
}

/// What an agent key may spend.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Policy {
    /// SEP-41 token the agent may move (e.g. the USDC contract).
    pub token: Address,
    /// Largest single payment, in token base units.
    pub max_per_payment: i128,
    /// Largest total per UTC day, in token base units.
    pub max_per_day: i128,
    /// Addresses the agent may pay.
    pub merchants: Vec<Address>,
    /// Unix time (seconds) after which the agent key stops working.
    pub expires_at: u64,
}

#[contracttype]
#[derive(Clone)]
enum DataKey {
    Owner,
    Agent(BytesN<32>),
    Spent(BytesN<32>, u64),
}

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum WalletError {
    UnknownSigner = 1,
    OneSignatureOnly = 2,
    AgentCannotCallThis = 3,
    OverPaymentLimit = 4,
    OverDailyLimit = 5,
    MerchantNotAllowed = 6,
    AgentExpired = 7,
    InvalidPolicy = 8,
    NotPayer = 9,
    InvalidAmount = 10,
}

#[contractevent(topics = ["agent_set"], data_format = "single-value")]
pub struct AgentSet {
    #[topic]
    pub agent: BytesN<32>,
    pub policy: Policy,
}

#[contractevent(topics = ["agent_revoked"])]
pub struct AgentRevoked {
    #[topic]
    pub agent: BytesN<32>,
}

const DAY_SECONDS: u64 = 86_400;
// Daily counters live in temporary storage for a little over two days.
const SPENT_TTL_LEDGERS: u32 = 2 * 17_280 + 1_000;
const INSTANCE_BUMP: u32 = 120 * 17_280;
const INSTANCE_THRESHOLD: u32 = 60 * 17_280;

#[contract]
pub struct AgentWallet;

#[contractimpl]
impl AgentWallet {
    /// Deploy with the owner's ed25519 public key.
    pub fn __constructor(env: Env, owner: BytesN<32>) {
        env.storage().instance().set(&DataKey::Owner, &owner);
    }

    /// Give an agent key a spending policy (owner only).
    pub fn set_agent(env: Env, agent: BytesN<32>, policy: Policy) -> Result<(), WalletError> {
        env.current_contract_address().require_auth();
        if policy.max_per_payment <= 0
            || policy.max_per_day < policy.max_per_payment
            || policy.merchants.is_empty()
        {
            return Err(WalletError::InvalidPolicy);
        }
        if agent == Self::owner(env.clone()) {
            return Err(WalletError::InvalidPolicy);
        }
        env.storage().persistent().set(&DataKey::Agent(agent.clone()), &policy);
        bump(&env);
        AgentSet { agent, policy }.publish(&env);
        Ok(())
    }

    /// Remove an agent key (owner only). Takes effect at once.
    pub fn revoke_agent(env: Env, agent: BytesN<32>) {
        env.current_contract_address().require_auth();
        env.storage().persistent().remove(&DataKey::Agent(agent.clone()));
        AgentRevoked { agent }.publish(&env);
    }

    pub fn owner(env: Env) -> BytesN<32> {
        env.storage().instance().get(&DataKey::Owner).unwrap()
    }

    pub fn agent_policy(env: Env, agent: BytesN<32>) -> Option<Policy> {
        env.storage().persistent().get(&DataKey::Agent(agent))
    }

    /// How much this agent has spent in the current UTC day.
    pub fn spent_today(env: Env, agent: BytesN<32>) -> i128 {
        let day = env.ledger().timestamp() / DAY_SECONDS;
        env.storage()
            .temporary()
            .get(&DataKey::Spent(agent, day))
            .unwrap_or(0)
    }
}

#[contractimpl]
impl CustomAccountInterface for AgentWallet {
    type Signature = Vec<Signature>;
    type Error = WalletError;

    // Publishes no event on purpose: x402 facilitators only accept a payment
    // whose single event is the token transfer.
    #[allow(non_snake_case)]
    fn __check_auth(
        env: Env,
        signature_payload: Hash<32>,
        signatures: Vec<Signature>,
        auth_contexts: Vec<Context>,
    ) -> Result<(), WalletError> {
        if signatures.len() != 1 {
            return Err(WalletError::OneSignatureOnly);
        }
        let sig = signatures.get_unchecked(0);
        // Panics (fails auth) if the signature is wrong.
        env.crypto().ed25519_verify(
            &sig.public_key,
            &signature_payload.clone().into(),
            &sig.signature,
        );

        let owner: BytesN<32> = env.storage().instance().get(&DataKey::Owner).unwrap();
        if sig.public_key == owner {
            bump(&env);
            return Ok(());
        }

        let agent = sig.public_key;
        let policy: Policy = env
            .storage()
            .persistent()
            .get(&DataKey::Agent(agent.clone()))
            .ok_or(WalletError::UnknownSigner)?;

        let now = env.ledger().timestamp();
        if now >= policy.expires_at {
            return Err(WalletError::AgentExpired);
        }

        let day = now / DAY_SECONDS;
        let spent_key = DataKey::Spent(agent.clone(), day);
        let mut spent: i128 = env.storage().temporary().get(&spent_key).unwrap_or(0);
        let me = env.current_contract_address();

        for context in auth_contexts.iter() {
            // An agent may only call `transfer` on the policy token. Anything
            // else (changing its own policy, other tokens, other contracts,
            // deploying contracts) is refused.
            let call = match context {
                Context::Contract(call) => call,
                _ => return Err(WalletError::AgentCannotCallThis),
            };
            if call.contract != policy.token || call.fn_name != symbol_short!("transfer") {
                return Err(WalletError::AgentCannotCallThis);
            }
            if call.args.len() != 3 {
                return Err(WalletError::AgentCannotCallThis);
            }
            let from: Address = call
                .args
                .get_unchecked(0)
                .try_into_val(&env)
                .map_err(|_| WalletError::AgentCannotCallThis)?;
            let to: Address = call
                .args
                .get_unchecked(1)
                .try_into_val(&env)
                .map_err(|_| WalletError::AgentCannotCallThis)?;
            let amount: i128 = call
                .args
                .get_unchecked(2)
                .try_into_val(&env)
                .map_err(|_| WalletError::AgentCannotCallThis)?;

            if from != me {
                return Err(WalletError::NotPayer);
            }
            if amount <= 0 {
                return Err(WalletError::InvalidAmount);
            }
            if !policy.merchants.contains(&to) {
                return Err(WalletError::MerchantNotAllowed);
            }
            if amount > policy.max_per_payment {
                return Err(WalletError::OverPaymentLimit);
            }
            spent = spent
                .checked_add(amount)
                .ok_or(WalletError::OverDailyLimit)?;
            if spent > policy.max_per_day {
                return Err(WalletError::OverDailyLimit);
            }
        }

        env.storage().temporary().set(&spent_key, &spent);
        env.storage()
            .temporary()
            .extend_ttl(&spent_key, SPENT_TTL_LEDGERS, SPENT_TTL_LEDGERS);
        bump(&env);
        Ok(())
    }
}

fn bump(env: &Env) {
    env.storage()
        .instance()
        .extend_ttl(INSTANCE_THRESHOLD, INSTANCE_BUMP);
}

mod test;
