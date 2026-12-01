import { useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { login, register, setAuthToken, setCurrentUser } from '@/lib/api';
import { WorkspaceIcon } from '@/layout/WorkspaceIcon';

export function Login({ onLogin }: { onLogin: () => void }) {
  const navigate = useNavigate();
  const [isLogin, setIsLogin] = useState(true);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [sending, setSending] = useState(false);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError('');
    setSending(true);
    try {
      const authenticate = isLogin ? login : register;
      const { accessToken, user } = await authenticate({ email: email.trim(), password });
      setAuthToken(accessToken);
      setCurrentUser({ id: user.id, email: user.email });
      onLogin();
      navigate('/', { replace: true });
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : isLogin ? 'Sign-in failed.' : 'Account creation failed.');
    } finally {
      setSending(false);
    }
  }

  return (
    <section className="workspace-login layer-panel">
      <span className="workspace-login-icon"><WorkspaceIcon name="logo" /></span>
      <h1 className="workspace-heading">{isLogin ? 'Sign in' : 'Create an account'}</h1>
      <p className="workspace-subtitle">
        {isLogin ? 'Open your job search workspace.' : 'Save jobs and track applications in your workspace.'}
      </p>
      {error && <p role="alert" className="workspace-login-error">{error}</p>}
      <form className="workspace-login-form" onSubmit={handleSubmit}>
        <label htmlFor="login-email">Email</label>
        <input
          id="login-email"
          type="email"
          autoComplete="username"
          required
          value={email}
          onChange={event => setEmail(event.target.value)}
          placeholder="you@example.com"
        />
        <label htmlFor="login-password">Password</label>
        <input
          id="login-password"
          type="password"
          autoComplete={isLogin ? 'current-password' : 'new-password'}
          required
          minLength={8}
          value={password}
          onChange={event => setPassword(event.target.value)}
          aria-describedby={isLogin ? undefined : 'login-password-help'}
        />
        {!isLogin && <p id="login-password-help">Use at least 8 characters.</p>}
        <button type="submit" className="workspace-primary-button" disabled={sending}>
          {sending ? 'Please wait…' : isLogin ? 'Sign in' : 'Create account'}
        </button>
      </form>
      <div className="workspace-login-switch">
        <span>{isLogin ? 'New to JobNavigator?' : 'Already have an account?'}</span>
        <button
          type="button"
          disabled={sending}
          onClick={() => {
            setError('');
            setIsLogin(!isLogin);
          }}
        >
          {isLogin ? 'Create an account' : 'Sign in'}
        </button>
      </div>
    </section>
  );
}
