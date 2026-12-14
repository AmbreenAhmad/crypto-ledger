// Sign-in page: creates the sign-in on first visit, otherwise signs in. Then opens the Home page.
"use strict";
const $ = (id) => document.getElementById(id);
let setup = false;

(async () => {
  const s = await fetch("/api/auth/status").then((r) => r.json());
  if (s.user) return location.replace("/");
  setup = s.setup;
  if (setup) {
    $("h").textContent = "Create your sign-in";
    $("sub").textContent = "First time here: choose a name and a password. You'll use them every time you open the app.";
    $("password").autocomplete = "new-password";
    $("again-wrap").hidden = false;
    $("go-t").textContent = "Create and open";
    $("note").textContent = "The password is never stored, only a scrambled check of it. Write it down somewhere safe: it can't be read back.";
  }
  $("name").focus();
})();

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
    location.replace("/");
  } catch (err) {
    $("err").textContent = err.message;
    $("password").value = "";
    $("password").focus();
  } finally {
    $("go").disabled = false;
    $("go").classList.remove("loading");
  }
};
