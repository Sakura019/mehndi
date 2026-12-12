/* =====================================================================
   MEHENDI MAHAL FRONTEND
   No services, prices, bookings or DB code lives here.
   Everything goes through ONE Supabase Edge Function: POST { action, ... }
   ===================================================================== */

const CONFIG = {
  API_URL: "https://vixninanoadzvwurimnm.supabase.co/functions/v1/api",
  LOCK_BROWSING: true // true = login needed to search / view designs
};

const FALLBACK_IMG = "https://images.unsplash.com/photo-1557151331-5d93debb2e9f?w=800&q=80";

// ---------- helpers ----------
const $ = (id) => document.getElementById(id);
const esc = (s) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const money = (n) => "₹" + Number(n || 0).toLocaleString("en-IN");
const readJSON = (k) => { try { return JSON.parse(localStorage.getItem(k)); } catch { return null; } };
const fmtCount = (n) => (n >= 1000 ? (n / 1000).toFixed(1).replace(".0", "") + "k" : String(n));
const ratingText = (p) => `⭐ ${Number(p.rating_avg).toFixed(1)} (${fmtCount(p.rating_count)})`;
const fmtDur = (m) => (m >= 60 ? `${Math.floor(m / 60)}h${m % 60 ? " " + (m % 60) + "m" : ""}` : `${m} min`);
const fmtDate = (d) => new Date(d + "T00:00:00").toLocaleDateString("en-IN", { weekday: "short", day: "numeric", month: "short", year: "numeric" });
const isoDate = (d) => new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10);

// ---------- state ----------
const state = {
  session: readJSON("mm_session"),
  user: readJSON("mm_user"),
  profile: {},
  stats: { bookings: 0, favorites: 0 },
  byId: new Map(),
  favs: new Set(),
  favItems: [],
  current: null,
  category: "all",
  sort: "popular",
  query: "",
  authMode: "login",
  lastBookingId: null,
  bk: { service: null, people: 1, visit: "Home Visit", date: "", slot: "", coupon: null, quote: null }
};

// ---------- API client ----------
async function api(action, payload = {}, opts = {}) {
  const headers = { "Content-Type": "application/json" };
  if (state.session) headers.Authorization = "Bearer " + state.session.access_token;

  let res;
  try {
    res = await fetch(CONFIG.API_URL, { method: "POST", headers, body: JSON.stringify({ action, ...payload }) });
  } catch {
    if (!opts.silent) showToast("🌐 Can't reach server. Check your internet.");
    throw new Error("network");
  }
  const out = await res.json().catch(() => ({ ok: false, error: "Bad server response" }));

  if (res.status === 401 && state.session && !["login", "register", "refresh"].includes(action)) {
    if (await tryRefresh()) return api(action, payload, opts);
    clearSession();
    updateAuthUI();
  }
  if (!out.ok) {
    if (!opts.silent) showToast("❌ " + out.error);
    throw new Error(out.error);
  }
  return out.data;
}

async function tryRefresh() {
  if (!state.session?.refresh_token) return false;
  try {
    const d = await api("refresh", { refresh_token: state.session.refresh_token }, { silent: true });
    saveSession(d.session, state.user);
    return true;
  } catch { return false; }
}

function saveSession(session, user) {
  state.session = session;
  state.user = user;
  localStorage.setItem("mm_session", JSON.stringify(session));
  localStorage.setItem("mm_user", JSON.stringify(user));
}
function clearSession() {
  state.session = null; state.user = null; state.profile = {};
  state.favs = new Set(); state.favItems = [];
  state.stats = { bookings: 0, favorites: 0 };
  localStorage.removeItem("mm_session");
  localStorage.removeItem("mm_user");
}

// ---------- INIT ----------
window.addEventListener("DOMContentLoaded", async () => {
  document.querySelectorAll(".modal, .lock").forEach((m) =>
    m.addEventListener("click", (e) => { if (e.target === m) m.style.display = "none"; }));
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") document.querySelectorAll(".modal, .lock").forEach((m) => (m.style.display = "none"));
  });

  // booking date limits: tomorrow .. +90 days
  const d1 = new Date(); d1.setDate(d1.getDate() + 1);
  const d2 = new Date(); d2.setDate(d2.getDate() + 90);
  $("bkDate").min = isoDate(d1);
  $("bkDate").max = isoDate(d2);

  updateAuthUI();
  renderSkeleton("homeProducts", 4);
  renderSkeleton("shopProducts", 8);

  if (state.session) await hydrateUser();
  await Promise.all([loadHome(), loadShop()]);
});

async function hydrateUser() {
  try {
    const [me] = await Promise.all([api("me", {}, { silent: true }), loadFavs(true)]);
    state.user = { ...state.user, ...me.user };
    state.profile = me.user;
    state.stats = me.stats;
  } catch { /* api() cleared invalid session */ }
  updateAuthUI();
}

// ---------- toast & modals ----------
let toastTimer;
function showToast(msg) {
  const t = $("toast");
  t.innerText = msg;
  t.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove("show"), 2800);
}
function openModal(id) { $(id).style.display = "flex"; }
function closeModal(id) { $(id).style.display = "none"; }

function requireLogin() {
  if (!state.session) { openModal("lockScreen"); return false; }
  return true;
}
function goLogin() { closeModal("lockScreen"); openLoginModal(); }

// ---------- AUTH ----------
function openLoginModal() { updateAuthUI(); openModal("loginModal"); }

function setAuthTab(mode) {
  state.authMode = mode;
  $("tabLogin").classList.toggle("active", mode === "login");
  $("tabSignup").classList.toggle("active", mode === "signup");
  $("authName").style.display = mode === "signup" ? "block" : "none";
  $("authSubmit").innerText = mode === "signup" ? "Create Account 🎀" : "Login ✨";
  $("pass").autocomplete = mode === "signup" ? "new-password" : "current-password";
  $("loginMsg").innerText = "";
}

async function submitAuth() {
  const email = $("email").value.trim();
  const password = $("pass").value;
  const msg = $("loginMsg");
  msg.style.color = "#dc2626";

  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email) || password.length < 6) {
    msg.innerText = "❌ Enter a valid email and a 6+ character password";
    return;
  }
  const btn = $("authSubmit");
  btn.disabled = true;
  msg.innerText = "";
  try {
    const action = state.authMode === "signup" ? "register" : "login";
    const d = await api(action, { email, password, name: $("authName").value.trim() }, { silent: true });
    saveSession(d.session, d.user);
    $("pass").value = "";
    closeModal("lockScreen");
    closeModal("loginModal");
    await hydrateUser();
    showToast(`✅ Welcome, ${d.user.name}! 🌿`);
    refreshCards();
  } catch (e) {
    msg.innerText = "❌ " + e.message;
  } finally { btn.disabled = false; }
}

async function logoutUser() {
  try { await api("logout", {}, { silent: true }); } catch { /* ignore */ }
  clearSession();
  closeModal("loginModal");
  updateAuthUI();
  refreshCards();
  showToast("Logged out successfully 👋");
}

function updateAuthUI() {
  const u = state.user;
  const hint = $("heroLockHint");
  $("authView").style.display = u ? "none" : "block";
  $("accountView").style.display = u ? "block" : "none";
  $("favCount").innerText = state.favs.size;

  if (u) {
    $("navLoginBtn").innerText = `Hi, ${u.name} 🌿`;
    hint.innerText = `✨ Logged in as ${u.name} — you can book now!`;
    hint.style.color = "#86efac";
    $("accHello").innerText = `Welcome Back, ${u.name}!`;
    $("accEmail").innerText = u.email;
    $("accName").value = state.profile.name ?? u.name ?? "";
    $("accPhone").value = state.profile.phone ?? "";
    $("accAddress").value = state.profile.address ?? "";
    $("accBookings").innerText = state.stats.bookings ?? 0;
    $("accFav").innerText = state.favs.size;
  } else {
    $("navLoginBtn").innerText = "Login 🌿";
    hint.innerText = "🔒 Login is required to view designs & book an artist";
    hint.style.color = "";
  }
}

async function saveProfile() {
  try {
    const p = await api("update_profile", {
      name: $("accName").value, phone: $("accPhone").value, address: $("accAddress").value
    });
    state.profile = { ...state.profile, ...p };
    state.user.name = p.name;
    localStorage.setItem("mm_user", JSON.stringify(state.user));
    updateAuthUI();
    showToast("💾 Profile saved!");
  } catch { /* toast shown */ }
}

// ---------- SERVICES ----------
function remember(list) { list.forEach((p) => state.byId.set(p.id, p)); }
function renderSkeleton(id, n) {
  $(id).innerHTML = Array.from({ length: n }, () => `<div class="card skeleton"></div>`).join("");
}
function emptyState(msg) { return `<p class="empty-state">${msg}</p>`; }

function cardHTML(p, isHome) {
  const off = p.mrp > p.price ? Math.round(((p.mrp - p.price) / p.mrp) * 100) : 0;
  const saved = state.favs.has(p.id);
  return `
    <div class="card">
      <button class="wish-btn" data-fav="${p.id}" onclick="toggleFav(${p.id})" aria-label="Save design">${saved ? "❤️" : "🤍"}</button>
      ${off ? `<span class="off-badge">${off}% OFF</span>` : ""}
      <img src="${esc(p.image_url)}" alt="${esc(p.name)}" loading="lazy" onclick="viewDetails(${p.id})"
           onerror="this.onerror=null;this.src='${FALLBACK_IMG}'">
      <div class="cat">${esc(p.tag)} • ${esc(p.category)}</div>
      <h3>${esc(p.name)}</h3>
      <div class="rating">${ratingText(p)} • ⏱ ${fmtDur(p.duration_min)}</div>
      <p>${esc(p.description)}</p>
      <div class="price">${money(p.price)} <span class="old">${money(p.mrp)}</span> <small class="per-person">/ person</small></div>
      ${isHome
        ? `<button class="pink" onclick="viewDetails(${p.id})">View Design 🔍</button>`
        : `<button onclick="openBooking(${p.id})">Book Now 📅</button>
           <button class="pink" style="margin-top:8px;" onclick="viewDetails(${p.id})">View Details</button>`}
    </div>`;
}

async function loadHome() {
  try {
    const list = await api("services", { sort: "rating", limit: 4 }, { silent: true });
    remember(list);
    state.home = list;
    $("homeProducts").innerHTML = list.map((p) => cardHTML(p, true)).join("");
  } catch { $("homeProducts").innerHTML = emptyState("Couldn't load designs. Please try again 💔"); }
}

async function loadShop() {
  try {
    const list = await api("services", { category: state.category, sort: state.sort, search: state.query }, { silent: true });
    remember(list);
    state.shop = list;
    $("shopProducts").innerHTML = list.length
      ? list.map((p) => cardHTML(p, false)).join("")
      : emptyState(`No designs found${state.query ? ` for "${esc(state.query)}"` : ""} 💔`);
    $("shopCount").innerText = `${list.length} design(s)`;
    $("searchResult").innerText = state.query ? `${list.length} design(s) found for "${state.query}"` : "";
  } catch { $("shopProducts").innerHTML = emptyState("Couldn't load designs. Please try again 💔"); }
}

function refreshCards() {
  if (state.home) $("homeProducts").innerHTML = state.home.map((p) => cardHTML(p, true)).join("");
  if (state.shop?.length) $("shopProducts").innerHTML = state.shop.map((p) => cardHTML(p, false)).join("");
}

async function checkLoginAndSearch() {
  if (CONFIG.LOCK_BROWSING && !requireLogin()) return;
  state.query = $("homeSearch").value.trim();
  state.category = "all";
  document.querySelectorAll(".shop-bar button").forEach((b, i) => b.classList.toggle("active", i === 0));
  renderSkeleton("shopProducts", 4);
  await loadShop();
  $("shop").scrollIntoView({ behavior: "smooth" });
}

async function filterShop(cat, btn) {
  if (CONFIG.LOCK_BROWSING && !requireLogin()) return;
  document.querySelectorAll(".shop-bar button").forEach((b) => b.classList.remove("active"));
  btn.classList.add("active");
  state.category = cat;
  await loadShop();
}

async function changeSort(v) {
  if (CONFIG.LOCK_BROWSING && !requireLogin()) { $("sortSelect").value = state.sort; return; }
  state.sort = v;
  await loadShop();
}

// ---------- DETAILS + REVIEWS ----------
async function viewDetails(id) {
  if (CONFIG.LOCK_BROWSING && !requireLogin()) return;
  const p = state.byId.get(id);
  if (!p) return;
  state.current = p;
  $("mImg").src = p.image_url;
  $("mImg").onerror = function () { this.onerror = null; this.src = FALLBACK_IMG; };
  $("mTag").innerText = `${p.tag} • ${p.category}`;
  $("mName").innerText = p.name;
  $("mRating").innerText = ratingText(p);
  $("mDesc").innerText = p.description;
  $("mPrice").innerText = money(p.price);
  $("mOld").innerText = money(p.mrp);
  $("mDuration").innerText = `⏱ Takes about ${fmtDur(p.duration_min)} per person`;
  $("reviewsList").innerHTML = `<p class="muted">Loading reviews…</p>`;
  $("revComment").value = "";
  openModal("detailModal");
  try {
    renderReviews(await api("service", { id }, { silent: true }));
  } catch { $("reviewsList").innerHTML = `<p class="muted">Couldn't load reviews.</p>`; }
}

function renderReviews(d) {
  state.byId.set(d.service.id, d.service);
  if (state.current?.id === d.service.id) {
    state.current = d.service;
    $("mRating").innerText = ratingText(d.service);
  }
  $("reviewsList").innerHTML = d.reviews.length
    ? d.reviews.map((r) => `
        <div class="review">
          <b>${esc(r.profiles?.name || "Customer")}</b> <span class="stars">${"⭐".repeat(r.rating)}</span>
          ${r.comment ? `<p>${esc(r.comment)}</p>` : ""}
        </div>`).join("")
    : `<p class="muted">No written reviews yet. Be the first! 🌿</p>`;
}

async function submitReview() {
  if (!requireLogin() || !state.current) return;
  try {
    const d = await api("review_add", {
      service_id: state.current.id, rating: $("revRating").value, comment: $("revComment").value
    });
    renderReviews(d);
    $("revComment").value = "";
    showToast("⭐ Thanks for your review!");
    loadHome(); loadShop();
  } catch { /* toast shown */ }
}

function bookFromModal() { closeModal("detailModal"); openBooking(state.current.id); }

// ---------- FAVORITES ----------
async function loadFavs(silent) {
  const list = await api("fav_get", {}, { silent: !!silent });
  remember(list);
  state.favs = new Set(list.map((p) => p.id));
  state.favItems = list;
  $("favCount").innerText = state.favs.size;
}

async function toggleFav(id) {
  if (!requireLogin()) return;
  try {
    const { saved } = await api("fav_toggle", { service_id: id });
    saved ? state.favs.add(id) : state.favs.delete(id);
    document.querySelectorAll(`[data-fav="${id}"]`).forEach((b) => (b.innerText = saved ? "❤️" : "🤍"));
    $("favCount").innerText = state.favs.size;
    showToast(saved ? "❤️ Design saved" : "💔 Removed from saved");
    if ($("favModal").style.display === "flex") openFavModal();
  } catch { /* toast shown */ }
}

async function openFavModal() {
  if (!requireLogin()) return;
  openModal("favModal");
  try { await loadFavs(); } catch { return; }
  $("favItemsList").innerHTML = state.favItems.length
    ? state.favItems.map((p) => `
        <div class="cart-item">
          <img src="${esc(p.image_url)}" alt="${esc(p.name)}">
          <div class="cart-item-info"><h4>${esc(p.name)}</h4><span>${money(p.price)} / person</span></div>
          <div class="qty-controls">
            <button title="Book" onclick="closeModal('favModal');openBooking(${p.id})">📅</button>
            <button title="Remove" onclick="toggleFav(${p.id})">✕</button>
          </div>
        </div>`).join("")
    : `<p class="empty-state">No saved designs yet 🤍<br>Tap the heart on any design!</p>`;
}

// ---------- BOOKING FLOW ----------
function openBooking(id) {
  if (!requireLogin()) return;
  const s = state.byId.get(id);
  if (!s) return;
  state.bk = { service: s, people: 1, visit: "Home Visit", date: "", slot: "", coupon: null, quote: null };
  $("bkService").innerHTML = `<b>${esc(s.name)}</b> · ${money(s.price)} / person · ⏱ ${fmtDur(s.duration_min)}`;
  $("bkPeople").innerText = 1;
  $("bkDate").value = "";
  $("slotGrid").innerHTML = `<p class="muted">Pick a date to see available slots</p>`;
  $("couponInput").value = "";
  $("custName").value = state.profile.name || state.user?.name || "";
  $("custPhone").value = state.profile.phone || "";
  $("custAddress").value = state.profile.address || "";
  $("custNotes").value = "";
  setVisit("Home Visit", true);
  loadCoupons();
  refreshQuote();
  openModal("bookModal");
}

function changePeople(d) {
  const n = Math.min(10, Math.max(1, state.bk.people + d));
  state.bk.people = n;
  $("bkPeople").innerText = n;
  refreshQuote();
}

function setVisit(v, skipQuote) {
  state.bk.visit = v;
  $("visitHome").classList.toggle("active", v === "Home Visit");
  $("visitStudio").classList.toggle("active", v === "At Studio");
  $("custAddress").style.display = v === "Home Visit" ? "block" : "none";
  if (!skipQuote) refreshQuote();
}

async function loadSlots() {
  const date = $("bkDate").value;
  state.bk.date = date; state.bk.slot = "";
  if (!date) return;
  $("slotGrid").innerHTML = `<p class="muted">Checking availability…</p>`;
  try {
    const slots = await api("slots", { date }, { silent: true });
    $("slotGrid").innerHTML = slots.map((s) => `
      <button class="slot ${s.left < 1 ? "full" : ""}" ${s.left < 1 ? "disabled" : ""} data-slot="${esc(s.slot)}" onclick="pickSlot('${esc(s.slot)}')">
        ${esc(s.slot)}<small>${s.left < 1 ? "Full" : s.left + " left"}</small>
      </button>`).join("");
  } catch { $("slotGrid").innerHTML = `<p class="muted">Couldn't load slots. Try another date.</p>`; }
}

function pickSlot(slot) {
  state.bk.slot = slot;
  document.querySelectorAll(".slot").forEach((b) => b.classList.toggle("active", b.dataset.slot === slot));
}

async function refreshQuote() {
  const b = state.bk;
  try {
    const q = await api("quote", { service_id: b.service.id, people: b.people, visit: b.visit, coupon: b.coupon }, { silent: true });
    if (q.coupon_error) { showToast("🎟️ " + q.coupon_error); b.coupon = null; }
    b.quote = q;
    renderQuote();
  } catch { /* leave previous totals */ }
}

function renderQuote() {
  const { service, people, quote: q } = state.bk;
  if (!q) return;
  $("sumLabel").innerText = `${service.name} × ${people}`;
  $("sumSub").innerText = money(q.subtotal);
  $("discountRow").style.display = q.discount ? "flex" : "none";
  $("discountLabel").innerHTML = `Coupon <b>${esc(q.coupon)}</b> <a href="#" onclick="removeCoupon();return false;" style="color:#dc2626;font-size:12px;">remove</a>`;
  $("sumDisc").innerText = "-" + money(q.discount);
  $("sumTravel").innerText = q.travel_fee ? money(q.travel_fee) : state.bk.visit === "At Studio" ? "None" : "FREE ✨";
  $("sumTravel").style.color = q.travel_fee ? "#555" : "#16a34a";
  $("sumTotal").innerText = money(q.total);
  const left = 2000 - (q.subtotal - q.discount);
  $("freeTravelNote").innerText = state.bk.visit === "Home Visit" && left > 0 ? `🚗 Add ${money(left)} more for FREE travel` : "";
}

async function applyCoupon() {
  const code = $("couponInput").value.trim().toUpperCase();
  if (!code) return showToast("Enter a coupon code");
  const b = state.bk;
  try {
    const q = await api("quote", { service_id: b.service.id, people: b.people, visit: b.visit, coupon: code }, { silent: true });
    if (q.coupon_error) return showToast("🎟️ " + q.coupon_error);
    b.coupon = q.coupon; b.quote = q;
    $("couponInput").value = "";
    renderQuote();
    showToast(`🎉 ${q.coupon} applied — you saved ${money(q.discount)}`);
  } catch { /* toast */ }
}
function removeCoupon() { state.bk.coupon = null; refreshQuote(); }

async function loadCoupons() {
  if (!state.couponList) {
    try { state.couponList = await api("coupons", {}, { silent: true }); } catch { state.couponList = []; }
  }
  $("couponChips").innerHTML = state.couponList
    .map((c) => `<span class="chip" title="${esc(c.description)}" onclick="$('couponInput').value='${esc(c.code)}';applyCoupon()">${esc(c.code)}</span>`)
    .join("");
}

async function placeBooking() {
  const b = state.bk;
  const name = $("custName").value.trim();
  const phone = $("custPhone").value.trim();
  const address = $("custAddress").value.trim();

  if (!b.date) return showToast("📅 Please pick a date");
  if (!b.slot) return showToast("⏰ Please pick a time slot");
  if (!name || !/^[6-9]\d{9}$/.test(phone)) return showToast("❌ Enter your name & a valid 10-digit phone");
  if (b.visit === "Home Visit" && address.length < 8) return showToast("🏠 Enter your full address with pincode");

  const btn = $("placeBtn");
  btn.disabled = true; btn.innerText = "Booking…";
  try {
    const r = await api("booking_place", {
      service_id: b.service.id, people: b.people, visit: b.visit, date: b.date, slot: b.slot,
      name, phone, address, notes: $("custNotes").value.trim(), payment: $("payMethod").value, coupon: b.coupon
    });
    state.lastBookingId = r.id;
    $("confId").innerText = r.id;
    $("confService").innerText = `${r.service} × ${b.people}`;
    $("confWhen").innerText = `${fmtDate(r.date)}, ${r.slot}`;
    $("confTotal").innerText = money(r.total);
    $("confPay").innerText = r.payment;
    closeModal("bookModal");
    openModal("confirmModal");
    state.profile = { ...state.profile, phone, address: address || state.profile.address };
    state.stats.bookings++;
  } catch { /* toast shown */ }
  finally { btn.disabled = false; btn.innerText = "Confirm Booking 🌿"; }
}

function closeConfirmAndTrack() {
  closeModal("confirmModal");
  openTrackModal();
  $("trackInput").value = state.lastBookingId;
  trackBooking();
}

// ---------- BOOKINGS & TRACKING ----------
function stepsFor(visit) {
  return [
    [1, "✅", "Booking Confirmed", "Your slot is reserved"],
    [2, "🎨", "Artist Assigned", "A trained artist has been assigned"],
    visit === "Home Visit"
      ? [3, "🚗", "Artist On The Way", "Your artist is heading to your location"]
      : [3, "🏬", "Ready For You At Studio", "Please arrive at your slot time"],
    [4, "🌿", "Completed", "Enjoy your beautiful mehndi! Don't forget to review"]
  ];
}

function bookingCard(o) {
  const cancelled = o.step === 0;
  const timeline = cancelled
    ? `<div class="track-step cancelled">❌ <div><b>Booking Cancelled</b><br><small>Your slot has been released</small></div></div>`
    : stepsFor(o.visit_type).map(([n, ic, t, s]) =>
        `<div class="track-step ${o.step >= n ? "done" : ""}">${ic} <div><b>${t}</b><br><small>${s}</small></div></div>`).join("");
  const artist = o.artists ? `<br>🎨 Artist: <b>${esc(o.artists.name)}</b> (${o.artists.experience_years} yrs exp.)` : "";
  return `
    <div class="track-card ${cancelled ? "is-cancelled" : ""}">
      <p class="tc-head"><b>Booking ID: ${esc(o.id)}</b> <span class="tc-status ${cancelled ? "bad" : ""}">● ${esc(o.status)}</span></p>
      <p class="tc-meta"><b>${esc(o.service_name)}</b> × ${o.people} • ${esc(o.visit_type)}<br>
        📅 ${fmtDate(o.booking_date)}, ${esc(o.slot)}${artist}<br>
        Total: <b>${money(o.total)}</b> (${esc(o.payment_method)})
        ${o.discount ? ` • Saved ${money(o.discount)} with ${esc(o.coupon_code)}` : ""}</p>
      ${timeline}
      <div class="tc-actions">
        ${o.step >= 1 && o.step <= 2 ? `<button class="btn-outline" onclick="cancelBooking('${esc(o.id)}')">Cancel Booking</button>` : ""}
        ${o.step >= 1 && o.step <= 3 ? `<button class="btn-dark" onclick="advanceBooking('${esc(o.id)}')">⏩ Demo: Next Step</button>` : ""}
      </div>
    </div>`;
}

async function openTrackModal() {
  if (!requireLogin()) return;
  openModal("trackModal");
  await loadBookings();
}

async function loadBookings() {
  $("ordersList").innerHTML = `<p class="muted">Loading your bookings…</p>`;
  try {
    const list = await api("bookings_list", {}, { silent: true });
    state.stats.bookings = list.length;
    $("ordersList").innerHTML = list.length
      ? list.map(bookingCard).join("")
      : emptyState("No bookings yet 🌿 Your first booking will show up here!");
  } catch { $("ordersList").innerHTML = emptyState("Couldn't load bookings."); }
}

async function trackBooking() {
  const id = $("trackInput").value.trim().toUpperCase();
  const box = $("trackResult");
  if (!id) { box.innerHTML = `<p class="err-text">Please enter a Booking ID</p>`; return; }
  try {
    const o = await api("booking_track", { id }, { silent: true });
    box.dataset.id = o.id;
    box.innerHTML = bookingCard(o);
  } catch (e) {
    box.dataset.id = "";
    box.innerHTML = `<p class="err-text">❌ ${esc(e.message)}</p>`;
  }
}

async function afterBookingChange() {
  await loadBookings();
  if ($("trackResult").dataset.id) await trackBooking();
}

async function cancelBooking(id) {
  if (!confirm(`Cancel booking ${id}?`)) return;
  try {
    await api("booking_cancel", { id });
    showToast("Booking cancelled");
    await afterBookingChange();
  } catch { /* toast shown */ }
}

async function advanceBooking(id) {
  try {
    const r = await api("demo_advance", { id });
    showToast(`📅 ${r.status}`);
    await afterBookingChange();
  } catch { /* toast shown */ }
}
