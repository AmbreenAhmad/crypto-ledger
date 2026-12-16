// Home page: the sign-in panel on the right. It creates the sign-in on first visit, otherwise signs in.
// Once signed in, the panel shows who is signed in, with links into the app and Sign out.
"use strict";
const $ = (id) => document.getElementById(id);
let setup = false;

// Old links such as /#prices now live under /app (#signin is this panel).
if (location.hash.length > 1 && location.hash !== "#signin") location.replace("/app" + location.hash);

function showSignedIn(user) {
  $("f").hidden = true;
  $("in").hidden = false;
  if (user) {
    $("in-sub").textContent = `Welcome back, ${user}. Your books are open.`;
    $("welcome").textContent = `Welcome back, ${user}.`;
    $("who").textContent = user;
    show("who", true);
    show("signout", true);
  } else {
    // This copy of the app runs without a sign-in.
    $("in").querySelector("h2").textContent = "Your books";
    $("in-sub").textContent = "Open the app to see your figures.";
    show("signout2", false);
  }
}

const show = (id, on) => ($(id).style.display = on ? "" : "none");

function showForm(isSetup) {
  setup = isSetup;
  $("in").hidden = true;
  $("f").hidden = false;
  show("who", false);
  show("signout", false);
  $("welcome").textContent = "";
  $("h").textContent = setup ? "Create your sign-in" : "Sign in";
  $("sub").textContent = setup
    ? "First time here: choose a name and a password. You'll use them every time you open the app."
    : "Sign in to open your books.";
  $("password").autocomplete = setup ? "new-password" : "current-password";
  $("again-wrap").hidden = !setup;
  $("go-t").textContent = setup ? "Create and open" : "Sign in";
  $("note").textContent = setup
    ? "The password is never stored, only a scrambled check of it. Write it down somewhere safe: it can't be read back."
    : 'Forgot the password? See "Forgot my password" in Help, or ask the person who set up this computer.';
}

async function load() {
  let s;
  try {
    const r = await fetch("/api/auth/status");
    if (r.status === 404) return showSignedIn(null);
    s = await r.json();
  } catch {
    return showForm(false);
  }
  if (s.user) return showSignedIn(s.user);
  showForm(s.setup);
  if (location.hash === "#signin" || matchMedia("(min-width: 981px)").matches) $("name").focus();
}

async function signOut() {
  await fetch("/api/auth/signout", { method: "POST" });
  $("password").value = "";
  load();
}
$("signout").onclick = signOut;
$("signout2").onclick = signOut;

$("f").onsubmit = async (e) => {
  e.preventDefault();
  const name = $("name").value.trim();
  const password = $("password").value;
  $("err").textContent = "";
  if (!name) return ($("err").textContent = "Enter your name.");
  if (setup && password.length < 8) return ($("err").textContent = "Use at least 8 characters for the password.");
  if (setup && password !== $("again").value) return ($("err").textContent = "The two passwords are different.");
  $("go").disabled = true;
  $("go").classList.add("loading");
  try {
    const r = await fetch(setup ? "/api/auth/setup" : "/api/auth/signin", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name, password }),
    });
    const j = await r.json();
    if (!r.ok) throw new Error(j.error || "Could not sign in");
    $("password").value = "";
    $("again").value = "";
    if (location.hash === "#signin") history.replaceState(null, "", "/");
    showSignedIn(j.user);
  } catch (err) {
    $("err").textContent = err.message;
    $("password").value = "";
    $("password").focus();
  } finally {
    $("go").disabled = false;
    $("go").classList.remove("loading");
  }
};

load();
