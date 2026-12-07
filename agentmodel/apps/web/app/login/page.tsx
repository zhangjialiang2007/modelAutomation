"use client";

import { FormEvent, useState } from "react";
import { useRouter } from "next/navigation";

export default function LoginPage() {
  const router = useRouter();
  const [username, setUsername] = useState("test");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/auth", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "login",
          username,
          password,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "登录失败");
      router.replace("/");
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="login-page">
      <form className="login-card" onSubmit={onSubmit}>
        <div className="login-brand">
          <span className="login-mark">TM</span>
          <div>
            <h1>TModel</h1>
            <p>登录后进入对应账号的独立项目空间</p>
          </div>
        </div>
        <label>
          用户名
          <input
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            autoComplete="username"
            required
          />
        </label>
        <label>
          密码
          <input
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            autoComplete="current-password"
            required
          />
        </label>
        {error ? <p className="login-error">{error}</p> : null}
        <button type="submit" disabled={busy}>
          {busy ? "登录中…" : "登录"}
        </button>
        <p className="login-hint">试用账号：test / test123</p>
      </form>
      <style jsx>{`
        .login-page {
          min-height: 100vh;
          display: grid;
          place-items: center;
          background: linear-gradient(160deg, #f4f1ea 0%, #e8eef5 100%);
          padding: 24px;
        }
        .login-card {
          width: min(400px, 100%);
          background: #fff;
          border: 1px solid #ddd7cc;
          border-radius: 16px;
          padding: 28px 24px;
          display: flex;
          flex-direction: column;
          gap: 14px;
          box-shadow: 0 12px 40px rgba(40, 36, 28, 0.08);
        }
        .login-brand {
          display: flex;
          gap: 12px;
          align-items: center;
          margin-bottom: 6px;
        }
        .login-mark {
          width: 44px;
          height: 44px;
          border-radius: 999px;
          background: #1f1f1f;
          color: #fff;
          display: grid;
          place-items: center;
          font-weight: 700;
          font-size: 14px;
        }
        h1 {
          margin: 0;
          font-size: 18px;
        }
        .login-brand p {
          margin: 2px 0 0;
          color: #666;
          font-size: 13px;
        }
        label {
          display: flex;
          flex-direction: column;
          gap: 6px;
          font-size: 13px;
          color: #333;
        }
        input {
          border: 1px solid #ccc6bb;
          border-radius: 10px;
          padding: 10px 12px;
          font-size: 14px;
        }
        button {
          margin-top: 4px;
          border: none;
          border-radius: 10px;
          background: #1f7a4c;
          color: #fff;
          padding: 11px 14px;
          font-size: 14px;
          cursor: pointer;
        }
        button:disabled {
          opacity: 0.6;
          cursor: wait;
        }
        .login-error {
          margin: 0;
          color: #b42318;
          font-size: 13px;
        }
        .login-hint {
          margin: 0;
          color: #888;
          font-size: 12px;
          text-align: center;
        }
      `}</style>
    </main>
  );
}
