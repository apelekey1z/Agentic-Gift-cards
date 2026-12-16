const $ = (id) => document.getElementById(id);
const TICKS = 40;
const KINDS = {
  paid: { label: "Completed", tone: "ok", icon: "gift" },
  refused: { label: "Refused", tone: "bad", icon: "prohibit" },
  blocked: { label: "Blocked", tone: "bad", icon: "shield-warning" },
};

let state;
let busy = false;
let pressed; // gets keyboard focus back when the result closes
let shownActivity = "";

// Building blocks

function make(tag, className, text = "") {
  const node = document.createElement(tag);
  node.className = className;
  node.textContent = text;
  return node;
}

function icon(name) {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  const use = document.createElementNS("http://www.w3.org/2000/svg", "use");
  use.setAttribute("href", `/assets/icons.svg#${name}`);
  svg.append(use);
  return svg;
}

const dollars = (amount) => `$${Number(amount).toFixed(2)}`;
const sentence = (text) => `${text[0].toUpperCase()}${text.slice(1)}.`;

async function api(path, body) {
  const res = await fetch(path, body && {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  }).catch(() => {
    throw new Error("The dashboard is not running. Start it again with npm run dashboard.");
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error);
  return data;
}

// Messages

let toastTimer;
function toast(message, keep = false) {
  clearTimeout(toastTimer);
  $("toast").textContent = message;
  $("toast").classList.add("show");
  if (!keep) toastTimer = setTimeout(() => $("toast").classList.remove("show"), 5000);
}

function showResult({ tone, icon: name, title, text, code = "", url = "" }) {
  $("toast").classList.remove("show");
  $("stamp").className = `stamp ${tone}`;
  $("stamp").replaceChildren(icon(name));
  $("dialog-title").textContent = title;
  $("dialog-text").textContent = text;
  $("code").textContent = code;
  $("code-box").hidden = !code;
  $("dialog-link").hidden = !url;
  $("dialog-link").href = url;
  $("dialog").showModal();
  $("dialog-close").focus();
}

// Page

function renderOverview({ wallet, balance, access }) {
  $("wallet").textContent = `Wallet ${wallet.slice(0, 5)}…${wallet.slice(-4)}`;
  $("wallet").href = `https://stellar.expert/explorer/testnet/contract/${wallet}`;
  $("balance").textContent = dollars(balance);

  const spent = Number(access?.spentToday ?? 0);
  const limit = Number(access?.perDay ?? 0);
  const share = limit ? spent / limit : 0;
  $("percent").textContent = `${Math.round(share * 100)}%`;
  $("spent").textContent = dollars(spent);
  $("per-day").textContent = dollars(limit);
  $("left").textContent = dollars(limit - spent);
  $("per-payment").textContent = dollars(access?.perPayment ?? 0);
  $("ticks").setAttribute("aria-valuemax", limit);
  $("ticks").setAttribute("aria-valuenow", spent);
  $("ticks").replaceChildren(
    ...Array.from({ length: TICKS }, (_, i) => make("i", i < Math.round(share * TICKS) ? "on" : "")),
  );

  $("access-state").replaceChildren(make("span", `pill ${access ? "ok" : "bad"}`, access ? "Active" : "Removed"));
  const ends = access && new Date(access.endsAt).toLocaleDateString("en-GB", { dateStyle: "medium" });
  const shops = access?.approvedShops === 1 ? "1 approved shop" : `${access?.approvedShops} approved shops`;
  $("access-note").textContent = access
    ? `Can pay ${shops}. Ends on ${ends}.`
    : "The agent cannot spend anything from this wallet.";
  $("toggle").textContent = access ? "Remove Access" : "Give Access";
  $("toggle").className = `btn ${access ? "danger" : "primary"}`;
}

function cardNote(card, access) {
  if (!access) return "Agent has no access";
  if (card.priceUsd > Number(access.perPayment)) return "Over payment limit";
  if (card.priceUsd > Number(access.perDay) - Number(access.spentToday)) return "Over daily limit";
  return "";
}

function renderCards({ cards, access }) {
  // Built once, then only the notes change, so a refresh never steals keyboard focus.
  if (!$("cards").childElementCount) {
    $("cards").append(...cards.map((card) => {
      const face = make("div", "face");
      face.dataset.brand = card.sku.split("-")[0];
      face.setAttribute("aria-hidden", "true");
      face.append(make("span", "", card.name.split(" ")[0]), make("b", "", `$${card.priceUsd}`));
      const buy = make("button", "btn primary", "Buy");
      buy.setAttribute("aria-label", `Buy ${card.name}`);
      buy.onclick = () => buyCard(card, buy);
      const body = make("div", "card-body");
      body.append(make("h3", "", card.name), make("span", "note"), buy);
      const node = make("article", "card");
      node.append(face, body);
      return node;
    }));
  }
  cards.forEach((card, i) => {
    const note = $("cards").children[i].querySelector(".note");
    const warning = cardNote(card, access);
    note.textContent = warning || `Pay ${dollars(card.priceUsd)} in USDC`;
    note.classList.toggle("over", Boolean(warning));
  });
}

function renderActivity({ activity }) {
  const next = JSON.stringify(activity);
  if (next === shownActivity) return;
  shownActivity = next;
  $("count").textContent = activity.length;
  $("empty").hidden = activity.length > 0;
  $("activity").replaceChildren(...activity.map((item) => {
    const { label, tone, icon: name } = KINDS[item.kind];
    const [title, reason] = item.text.split(": ");
    const when = new Date(item.at).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
    const tile = make("span", `tile ${tone}`);
    tile.append(icon(name));
    const what = make("div", "");
    what.append(make("b", "", title), make("small", "", reason ? `${reason}, ${when}` : when));
    const side = make("div", "side");
    if (item.amount) side.append(make("div", "num", `−${dollars(item.amount)}`));
    if (item.url) {
      const link = make("a", "", "View");
      link.href = item.url;
      link.target = "_blank";
      link.rel = "noreferrer";
      link.setAttribute("aria-label", `View on Stellar: ${title}`);
      link.append(icon("open"));
      side.append(link);
    }
    const row = make("li", "");
    row.append(tile, what, make("span", `pill ${tone}`, label), side);
    return row;
  }));
}

function render() {
  renderOverview(state);
  renderCards(state);
  renderActivity(state);
  $("attack-amount").textContent = `$${state.attackUsd}`;
  $("loading").hidden = true;
  $("content").hidden = false;
}

async function refresh() {
  state = await api("/api/state");
  render();
}

// Actions

async function act(button, progress, path, body, finish) {
  if (busy) return;
  busy = true;
  pressed = button;
  const buttons = document.querySelectorAll("main .btn");
  for (const each of buttons) each.disabled = true;
  button.setAttribute("aria-busy", "true");
  toast(progress, true);
  try {
    const result = await api(path, body);
    // Show the result first: it may hold a card code, and refreshing can fail.
    finish(result);
    await refresh().catch(() => {});
  } catch (error) {
    toast(error.message);
  } finally {
    busy = false;
    button.removeAttribute("aria-busy");
    for (const each of buttons) each.disabled = false;
  }
}

function buyCard(card, button) {
  return act(button, `Buying ${card.name}…`, "/api/buy", { sku: card.sku }, ({ bought, refused }) => {
    if (bought) {
      showResult({ tone: "ok", icon: "check", title: "Gift Card Bought", text: `${bought.card}, paid from your wallet.`, code: bought.code, url: bought.url });
    } else {
      showResult({ tone: "bad", icon: "prohibit", title: "Payment Refused", text: `${sentence(refused.reason)} Your wallet said no, so no money moved.` });
    }
  });
}

$("attack").onclick = () =>
  act($("attack"), "Sending the payment straight to the network…", "/api/attack", {}, ({ reason, url }) =>
    showResult({ tone: "ok", icon: "shield-check", title: "Attack Blocked", text: `${sentence(reason)} The payment failed on the blockchain and no money moved.`, url }),
  );

$("toggle").onclick = () => {
  const allowed = !state.access;
  return act($("toggle"), allowed ? "Giving access…" : "Removing access…", "/api/access", { allowed }, () =>
    toast(allowed ? "The agent can shop again, with the same limits." : "Access removed. The agent can no longer spend."),
  );
};

$("theme").onclick = () => {
  const root = document.documentElement;
  root.dataset.theme = root.dataset.theme === "light" ? "dark" : "light";
  try { localStorage.setItem("theme", root.dataset.theme); } catch {}
};

$("copy").onclick = async () => {
  try {
    await navigator.clipboard.writeText($("code").textContent);
    $("copy").replaceChildren(icon("check"));
    setTimeout(() => $("copy").replaceChildren(icon("copy")), 1500);
  } catch {
    getSelection().selectAllChildren($("code"));
  }
};
$("dialog-close").onclick = () => $("dialog").close();
$("dialog").onclose = () => pressed?.focus();

async function firstLoad() {
  try {
    await refresh();
  } catch (error) {
    $("loading").textContent = `${error.message} Trying again…`;
    setTimeout(firstLoad, 3_000);
  }
}
firstLoad();

// Purchases made by a real AI app show up here too.
setInterval(() => {
  if (!busy && !document.hidden && state) refresh().catch(() => {});
}, 10_000);
