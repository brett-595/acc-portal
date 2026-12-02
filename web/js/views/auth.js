import { supabase } from '../supabase.js';
import { usernameAvailable } from '../data.js';
import { html, mount, $, toast, friendlyError, setBusy } from '../ui.js';

const appUrl = () => window.location.origin + window.location.pathname;

function authShell(title, intro, body) {
  return html`
    <section class="auth">
      <div class="card auth-card">
        <h1>${title}</h1>
        ${intro ? html`<p class="muted">${intro}</p>` : ''}
        ${body}
      </div>
    </section>`;
}

const fieldError = (form, msg) => {
  const box = $('.form-error', form);
  box.textContent = msg || '';
  box.hidden = !msg;
  if (msg) box.focus();
};

// ---- Sign in ------------------------------------------------------------------
export function loginView(el) {
  mount(el, authShell('Sign in', 'Sign in to submit and track architectural requests for your home.', html`
    <form id="login" novalidate>
      <div class="form-error" role="alert" tabindex="-1" hidden></div>
      <label>Email <input name="email" type="email" autocomplete="email" required></label>
      <label>Password <input name="password" type="password" autocomplete="current-password" required></label>
      <button class="btn btn-primary btn-block" type="submit">Sign in</button>
    </form>
    <p class="auth-links"><a href="#/forgot">Forgot your password?</a></p>
    <p class="auth-links">New to the portal? <a href="#/register">Create an account</a></p>`));

  const form = $('#login', el);
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const { email, password } = Object.fromEntries(new FormData(form));
    if (!email || !password) return fieldError(form, 'Enter your email and password.');
    const btn = $('button[type=submit]', form);
    setBusy(btn, true, 'Signing in…');
    const { error } = await supabase.auth.signInWithPassword({ email: email.trim(), password });
    setBusy(btn, false);
    if (error) return fieldError(form, friendlyError(error));
    // The auth listener in app.js loads the user's lots and routes onward.
  });
}

// ---- Register -------------------------------------------------------------------
export function registerView(el) {
  mount(el, authShell('Create your account', 'You\'ll need the invitation code from your HOA mailing in the next step to link your home.', html`
    <form id="register" novalidate>
      <div class="form-error" role="alert" tabindex="-1" hidden></div>
      <label>Full name <input name="full_name" autocomplete="name" required></label>
      <label>Username
        <input name="username" autocomplete="username" required minlength="3" maxlength="32" pattern="[A-Za-z0-9_.\\-]{3,32}" aria-describedby="username-hint">
        <span class="hint" id="username-hint">3–32 letters, numbers, dots, dashes or underscores.</span>
      </label>
      <label>Email <input name="email" type="email" autocomplete="email" required></label>
      <label>Phone <span class="optional">(optional)</span> <input name="phone" type="tel" autocomplete="tel"></label>
      <label>Password
        <input name="password" type="password" autocomplete="new-password" required minlength="8" aria-describedby="pw-hint">
        <span class="hint" id="pw-hint">At least 8 characters.</span>
      </label>
      <label>Confirm password <input name="confirm" type="password" autocomplete="new-password" required></label>
      <button class="btn btn-primary btn-block" type="submit">Create account</button>
    </form>
    <p class="auth-links">Already registered? <a href="#/login">Sign in</a></p>`));

  const form = $('#register', el);
  const usernameInput = form.elements.username;
  const hint = $('#username-hint', form);

  usernameInput.addEventListener('blur', async () => {
    const u = usernameInput.value.trim();
    if (!/^[A-Za-z0-9_.-]{3,32}$/.test(u)) return;
    try {
      const ok = await usernameAvailable(u);
      hint.textContent = ok ? `"${u}" is available.` : `"${u}" is taken — try another.`;
      hint.classList.toggle('hint-bad', !ok);
    } catch { /* checked again on submit */ }
  });

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const v = Object.fromEntries(new FormData(form));
    v.username = v.username.trim();
    v.email = v.email.trim();
    if (!v.full_name.trim() || !v.username || !v.email || !v.password) return fieldError(form, 'Fill in all required fields.');
    if (!/^[A-Za-z0-9_.-]{3,32}$/.test(v.username)) return fieldError(form, 'Usernames are 3–32 letters, numbers, dots, dashes or underscores.');
    if (v.password.length < 8) return fieldError(form, 'Your password needs at least 8 characters.');
    if (v.password !== v.confirm) return fieldError(form, 'The two passwords don\'t match.');

    const btn = $('button[type=submit]', form);
    setBusy(btn, true, 'Creating account…');
    try {
      if (!(await usernameAvailable(v.username))) {
        setBusy(btn, false);
        return fieldError(form, `The username "${v.username}" is taken. Please choose another.`);
      }
      const { data, error } = await supabase.auth.signUp({
        email: v.email,
        password: v.password,
        options: {
          emailRedirectTo: appUrl(),
          data: { username: v.username, full_name: v.full_name.trim(), phone: v.phone.trim() },
        },
      });
      if (error) throw error;
      if (!data.session) {
        mount(el, authShell('Check your email', null, html`
          <p>We've sent a confirmation link to <strong>${v.email}</strong>. Open it to finish setting up your account, then sign in.</p>
          <p class="muted">Didn't get it? Check your spam folder, or <a href="#/register">try again</a>.</p>
          <a class="btn btn-secondary btn-block" href="#/login">Back to sign in</a>`));
      }
      // With a session, the auth listener routes to the next step.
    } catch (err) {
      setBusy(btn, false);
      fieldError(form, friendlyError(err));
    }
  });
}

// ---- Forgot password ------------------------------------------------------------
export function forgotView(el) {
  mount(el, authShell('Reset your password', 'Enter your account email and we\'ll send you a reset link.', html`
    <form id="forgot" novalidate>
      <div class="form-error" role="alert" tabindex="-1" hidden></div>
      <label>Email <input name="email" type="email" autocomplete="email" required></label>
      <button class="btn btn-primary btn-block" type="submit">Send reset link</button>
    </form>
    <p class="auth-links"><a href="#/login">Back to sign in</a></p>`));

  const form = $('#forgot', el);
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const email = form.elements.email.value.trim();
    if (!email) return fieldError(form, 'Enter your email.');
    const btn = $('button[type=submit]', form);
    setBusy(btn, true, 'Sending…');
    const { error } = await supabase.auth.resetPasswordForEmail(email, { redirectTo: appUrl() });
    setBusy(btn, false);
    if (error) return fieldError(form, friendlyError(error));
    mount(el, authShell('Check your email', null, html`
      <p>If an account exists for <strong>${email}</strong>, a reset link is on its way.</p>
      <a class="btn btn-secondary btn-block" href="#/login">Back to sign in</a>`));
  });
}

// ---- Choose a new password (after clicking the reset link) -------------------------
export function resetView(el, _params, ctx) {
  mount(el, authShell('Choose a new password', null, html`
    <form id="reset" novalidate>
      <div class="form-error" role="alert" tabindex="-1" hidden></div>
      <label>New password <input name="password" type="password" autocomplete="new-password" minlength="8" required></label>
      <label>Confirm new password <input name="confirm" type="password" autocomplete="new-password" required></label>
      <button class="btn btn-primary btn-block" type="submit">Save password</button>
    </form>`));

  const form = $('#reset', el);
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const { password, confirm } = Object.fromEntries(new FormData(form));
    if (password.length < 8) return fieldError(form, 'Your password needs at least 8 characters.');
    if (password !== confirm) return fieldError(form, 'The two passwords don\'t match.');
    const btn = $('button[type=submit]', form);
    setBusy(btn, true, 'Saving…');
    const { error } = await supabase.auth.updateUser({ password });
    setBusy(btn, false);
    if (error) return fieldError(form, friendlyError(error));
    toast('Password updated.');
    ctx.navigate('#/');
  });
}
