/**
 * 公开重置密码页。提交后立即生效，旧密码作废。
 */

const form = document.getElementById('resetForm');
const errEl = document.getElementById('resetError');
const statusEl = document.getElementById('resetStatus');
const btn = document.getElementById('btnReset');

form?.addEventListener('submit', async (e) => {
  e.preventDefault();
  errEl?.classList.add('hidden');
  const username = String(document.getElementById('username')?.value || '').trim();
  const password = String(document.getElementById('password')?.value || '');
  const password2 = String(document.getElementById('password2')?.value || '');
  if (password !== password2) {
    if (errEl) {
      errEl.textContent = '两次输入的密码不一致';
      errEl.classList.remove('hidden');
    }
    return;
  }
  if (btn) {
    btn.disabled = true;
    btn.textContent = '重置中…';
  }
  try {
    const res = await fetch('/api/auth/reset-password', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, password }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || '重置失败');
    if (statusEl) {
      statusEl.textContent = data.message || '密码已重置，请用新密码登录';
      statusEl.dataset.status = 'approved';
      statusEl.classList.remove('hidden');
    }
    form?.reset();
  } catch (err) {
    if (errEl) {
      errEl.textContent = err.message || String(err);
      errEl.classList.remove('hidden');
    }
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.textContent = '重置密码';
    }
  }
});
