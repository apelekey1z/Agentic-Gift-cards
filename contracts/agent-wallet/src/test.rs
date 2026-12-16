#![cfg(test)]
extern crate std;

use super::*;
use ed25519_dalek::{Signer, SigningKey};
use soroban_sdk::{
    auth::ContractContext,
    testutils::{Address as _, BytesN as _, Ledger},
    vec, Address, BytesN, Env, IntoVal, Symbol, Val,
};

struct Setup {
    env: Env,
    wallet: Address,
    token: Address,
    merchant: Address,
    owner_key: SigningKey,
    agent_key: SigningKey,
}

fn pk(env: &Env, key: &SigningKey) -> BytesN<32> {
    BytesN::from_array(env, &key.verifying_key().to_bytes())
}

fn sign(env: &Env, key: &SigningKey, payload: &BytesN<32>) -> Vec<Signature> {
    let sig = key.sign(&payload.to_array()).to_bytes();
    vec![
        env,
        Signature {
            public_key: pk(env, key),
            signature: BytesN::from_array(env, &sig),
        },
    ]
}

fn transfer_ctx(env: &Env, token: &Address, from: &Address, to: &Address, amount: i128) -> Context {
    Context::Contract(ContractContext {
        contract: token.clone(),
        fn_name: Symbol::new(env, "transfer"),
        args: (from.clone(), to.clone(), amount).into_val(env),
    })
}

fn setup() -> Setup {
    let env = Env::default();
    env.ledger().set_timestamp(1_766_000_000);
    let owner_key = SigningKey::from_bytes(&[1u8; 32]);
    let agent_key = SigningKey::from_bytes(&[2u8; 32]);
    let wallet = env.register(AgentWallet, (pk(&env, &owner_key),));
    let token = Address::generate(&env);
    let merchant = Address::generate(&env);

    env.mock_all_auths();
    let client = AgentWalletClient::new(&env, &wallet);
    client.set_agent(
        &pk(&env, &agent_key),
        &Policy {
            token: token.clone(),
            max_per_payment: 25_0000000,
            max_per_day: 50_0000000,
            merchants: vec![&env, merchant.clone()],
            expires_at: 1_766_000_000 + 7 * 86_400,
        },
    );
    env.set_auths(&[]);

    Setup { env, wallet, token, merchant, owner_key, agent_key }
}

fn check(s: &Setup, key: &SigningKey, contexts: Vec<Context>) -> Result<(), WalletError> {
    let payload = BytesN::<32>::random(&s.env);
    let sigs = sign(&s.env, key, &payload);
    match s
        .env
        .try_invoke_contract_check_auth::<WalletError>(&s.wallet, &payload, sigs.into_val(&s.env), &contexts)
    {
        Ok(()) => Ok(()),
        Err(Ok(e)) => Err(e),
        Err(Err(_)) => panic!("host error"),
    }
}

#[test]
fn agent_can_pay_allowed_merchant_within_limits() {
    let s = setup();
    let ctx = transfer_ctx(&s.env, &s.token, &s.wallet, &s.merchant, 10_0000000);
    assert_eq!(check(&s, &s.agent_key, vec![&s.env, ctx]), Ok(()));
    let client = AgentWalletClient::new(&s.env, &s.wallet);
    assert_eq!(client.spent_today(&pk(&s.env, &s.agent_key)), 10_0000000);
}

#[test]
fn agent_refused_over_single_payment_cap() {
    let s = setup();
    let ctx = transfer_ctx(&s.env, &s.token, &s.wallet, &s.merchant, 26_0000000);
    assert_eq!(check(&s, &s.agent_key, vec![&s.env, ctx]), Err(WalletError::OverPaymentLimit));
}

#[test]
fn agent_refused_over_daily_cap_and_resets_next_day() {
    let s = setup();
    for _ in 0..2 {
        let ctx = transfer_ctx(&s.env, &s.token, &s.wallet, &s.merchant, 25_0000000);
        assert_eq!(check(&s, &s.agent_key, vec![&s.env, ctx]), Ok(()));
    }
    let ctx = transfer_ctx(&s.env, &s.token, &s.wallet, &s.merchant, 1);
    assert_eq!(check(&s, &s.agent_key, vec![&s.env, ctx.clone()]), Err(WalletError::OverDailyLimit));

    s.env.ledger().set_timestamp(1_766_000_000 + 86_400);
    assert_eq!(check(&s, &s.agent_key, vec![&s.env, ctx]), Ok(()));
}

#[test]
fn agent_refused_unknown_merchant() {
    let s = setup();
    let stranger = Address::generate(&s.env);
    let ctx = transfer_ctx(&s.env, &s.token, &s.wallet, &stranger, 1_0000000);
    assert_eq!(check(&s, &s.agent_key, vec![&s.env, ctx]), Err(WalletError::MerchantNotAllowed));
}

#[test]
fn agent_refused_other_token() {
    let s = setup();
    let other = Address::generate(&s.env);
    let ctx = transfer_ctx(&s.env, &other, &s.wallet, &s.merchant, 1_0000000);
    assert_eq!(check(&s, &s.agent_key, vec![&s.env, ctx]), Err(WalletError::AgentCannotCallThis));
}

#[test]
fn agent_cannot_change_its_own_policy() {
    let s = setup();
    let args: soroban_sdk::Vec<Val> = vec![&s.env];
    let ctx = Context::Contract(ContractContext {
        contract: s.wallet.clone(),
        fn_name: Symbol::new(&s.env, "set_agent"),
        args,
    });
    assert_eq!(check(&s, &s.agent_key, vec![&s.env, ctx]), Err(WalletError::AgentCannotCallThis));
}

#[test]
fn agent_refused_after_expiry() {
    let s = setup();
    s.env.ledger().set_timestamp(1_766_000_000 + 8 * 86_400);
    let ctx = transfer_ctx(&s.env, &s.token, &s.wallet, &s.merchant, 1_0000000);
    assert_eq!(check(&s, &s.agent_key, vec![&s.env, ctx]), Err(WalletError::AgentExpired));
}

#[test]
fn revoked_agent_is_unknown() {
    let s = setup();
    s.env.mock_all_auths();
    AgentWalletClient::new(&s.env, &s.wallet).revoke_agent(&pk(&s.env, &s.agent_key));
    s.env.set_auths(&[]);
    let ctx = transfer_ctx(&s.env, &s.token, &s.wallet, &s.merchant, 1_0000000);
    assert_eq!(check(&s, &s.agent_key, vec![&s.env, ctx]), Err(WalletError::UnknownSigner));
}

#[test]
fn owner_can_do_anything() {
    let s = setup();
    let stranger = Address::generate(&s.env);
    let ctx = transfer_ctx(&s.env, &s.token, &s.wallet, &stranger, 1_000_0000000);
    assert_eq!(check(&s, &s.owner_key, vec![&s.env, ctx]), Ok(()));
}

#[test]
fn stranger_key_is_refused() {
    let s = setup();
    let stranger = SigningKey::from_bytes(&[9u8; 32]);
    let ctx = transfer_ctx(&s.env, &s.token, &s.wallet, &s.merchant, 1_0000000);
    assert_eq!(check(&s, &stranger, vec![&s.env, ctx]), Err(WalletError::UnknownSigner));
}

#[test]
#[should_panic]
fn bad_signature_fails() {
    let s = setup();
    let payload = BytesN::<32>::random(&s.env);
    let other_payload = BytesN::<32>::random(&s.env);
    let sigs = sign(&s.env, &s.agent_key, &other_payload);
    let ctx = transfer_ctx(&s.env, &s.token, &s.wallet, &s.merchant, 1_0000000);
    s.env
        .try_invoke_contract_check_auth::<WalletError>(&s.wallet, &payload, sigs.into_val(&s.env), &vec![&s.env, ctx])
        .unwrap();
}

#[test]
fn invalid_policy_rejected() {
    let s = setup();
    s.env.mock_all_auths();
    let client = AgentWalletClient::new(&s.env, &s.wallet);
    let res = client.try_set_agent(
        &BytesN::random(&s.env),
        &Policy {
            token: s.token.clone(),
            max_per_payment: 10,
            max_per_day: 5,
            merchants: vec![&s.env, s.merchant.clone()],
            expires_at: 1_766_000_000 + 86_400,
        },
    );
    assert_eq!(res, Err(Ok(WalletError::InvalidPolicy)));
}
