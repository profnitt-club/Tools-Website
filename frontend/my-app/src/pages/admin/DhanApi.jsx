import { useState, useEffect } from 'react';
import api from '../../api';
import { FaKey, FaPlus, FaSyncAlt, FaCopy, FaCheckCircle, FaExclamationTriangle, FaBan } from 'react-icons/fa';

const formatDate = (value) =>
  value
    ? `${new Date(value).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short' })} IST`
    : 'Never';

const errorMessage = (err, fallback) => err.response?.data?.error || fallback;

const primaryButton =
  'flex items-center justify-center gap-2 px-6 py-3 rounded-xl bg-gradient-to-r from-pn-purple to-pn-lavender text-pn-darkest font-bold text-sm hover:opacity-90 transition-all duration-200 shadow-pn-glow disabled:opacity-50 disabled:cursor-not-allowed';

export default function DhanApi() {
  const [status, setStatus] = useState(null);
  const [keys, setKeys] = useState([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [refreshing, setRefreshing] = useState(false);
  const [refreshError, setRefreshError] = useState('');
  const [name, setName] = useState('');
  const [issuing, setIssuing] = useState(false);
  const [keyError, setKeyError] = useState('');
  const [newKey, setNewKey] = useState(null);
  const [copied, setCopied] = useState(false);

  const fetchData = async () => {
    try {
      const [statusRes, keysRes] = await Promise.all([api.get('/dhan/status'), api.get('/dhan/keys')]);
      setStatus(statusRes.data);
      setKeys(keysRes.data);
      setLoadError('');
    } catch (err) {
      setLoadError(errorMessage(err, 'Could not reach the server.'));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { fetchData(); }, []);

  const handleRefresh = async () => {
    if (
      status.isValid &&
      !window.confirm('The current token still works. Generating a new one may interrupt running projects until they fetch it. Continue?')
    ) return;

    setRefreshing(true);
    setRefreshError('');
    try {
      await api.post('/dhan/refresh');
    } catch (err) {
      setRefreshError(errorMessage(err, 'Failed to refresh the token.'));
    }
    await fetchData();
    setRefreshing(false);
  };

  const handleIssue = async (e) => {
    e.preventDefault();
    setIssuing(true);
    setKeyError('');
    try {
      const res = await api.post('/dhan/keys', { name });
      setNewKey(res.data);
      setCopied(false);
      setName('');
      fetchData();
    } catch (err) {
      setKeyError(errorMessage(err, 'Failed to issue the key.'));
    } finally {
      setIssuing(false);
    }
  };

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(newKey.key);
      setCopied(true);
    } catch {
      setKeyError('Could not copy automatically. Select the key and copy it manually.');
    }
  };

  const handleRevoke = async (key) => {
    if (!window.confirm(`Revoke the key for "${key.name}"? It stops working immediately and can't be restored.`)) return;
    setKeyError('');
    try {
      await api.delete(`/dhan/keys/${key.id}`);
      if (newKey?.id === key.id) setNewKey(null);
    } catch (err) {
      setKeyError(errorMessage(err, 'Failed to revoke the key.'));
    }
    fetchData();
  };

  if (loading) {
    return (
      <div className="flex items-center justify-center h-64">
        <div className="animate-spin rounded-full h-12 w-12 border-t-2 border-b-2 border-pn-purple"></div>
      </div>
    );
  }

  const activeCount = keys.filter((k) => !k.revoked_at).length;

  return (
    <div>
      <div className="mb-6 sm:mb-8">
        <h1 className="text-2xl sm:text-3xl font-bold text-white font-poppins">Dhan API</h1>
        <p className="text-gray-400 text-sm sm:text-base mt-1">
          A new Dhan token is generated every morning. Team projects fetch it with their own API key.
        </p>
      </div>

      {loadError && (
        <div role="alert" className="bg-red-500/10 border border-red-500/30 rounded-xl p-4 mb-6 text-sm text-red-300 flex items-center justify-between gap-4">
          <span>{loadError}</span>
          <button onClick={fetchData} className="font-bold underline flex-shrink-0">Try again</button>
        </div>
      )}

      {/* Token status */}
      {status && (
        <section className="bg-pn-card rounded-2xl border border-pn-purple/20 p-4 sm:p-6 mb-6">
          <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-4">
            <div>
              <div className="flex items-center gap-3 mb-3">
                <h2 className="text-lg font-bold text-white font-poppins">Token</h2>
                <span
                  className={`text-xs font-bold px-2.5 py-0.5 rounded-full border ${
                    status.isValid
                      ? 'bg-green-500/20 text-green-400 border-green-500/30'
                      : 'bg-yellow-500/20 text-yellow-400 border-yellow-500/30'
                  }`}
                >
                  {status.isValid ? 'Active' : 'No active token'}
                </span>
              </div>
              <dl className="text-sm space-y-1">
                <div className="flex gap-2">
                  <dt className="text-gray-400 w-24">Generated</dt>
                  <dd className="text-gray-200">{formatDate(status.generatedAt)}</dd>
                </div>
                <div className="flex gap-2">
                  <dt className="text-gray-400 w-24">{status.isValid || !status.expiresAt ? 'Expires' : 'Expired'}</dt>
                  <dd className="text-gray-200">{status.expiresAt ? formatDate(status.expiresAt) : '—'}</dd>
                </div>
              </dl>
            </div>
            <button onClick={handleRefresh} disabled={refreshing} className={primaryButton}>
              <FaSyncAlt className={refreshing ? 'animate-spin' : ''} />
              {refreshing ? 'Refreshing...' : 'Refresh now'}
            </button>
          </div>

          {refreshError && <p role="alert" className="mt-4 text-sm text-red-300">{refreshError}</p>}

          {status.lastError && (
            <div className="mt-4 bg-red-500/10 border border-red-500/30 rounded-xl p-3 text-sm text-red-300 flex items-start gap-2">
              <FaExclamationTriangle className="mt-0.5 flex-shrink-0" />
              <div className="min-w-0 break-words">
                <p>Last attempt failed on {formatDate(status.lastErrorAt)} ({status.failureCount} in a row).</p>
                {status.lastError !== refreshError && <p className="mt-1">{status.lastError}</p>}
              </div>
            </div>
          )}
        </section>
      )}

      {/* Issue key */}
      <section className="bg-pn-card rounded-2xl border border-pn-purple/20 p-4 sm:p-6 mb-6">
        <h2 className="text-lg font-bold text-white mb-1 font-poppins">Issue a key</h2>
        <p className="text-gray-400 text-sm mb-4">
          Use one key per project. Anyone with a key can access the Dhan account, so only give them to people you trust.
        </p>
        <form onSubmit={handleIssue} className="flex flex-col sm:flex-row gap-3">
          <input
            type="text"
            value={name}
            onChange={(e) => setName(e.target.value)}
            maxLength={100}
            required
            aria-label="Person and project"
            placeholder="Person and project, e.g. Asha - options scanner"
            className="flex-1 min-w-0 px-4 py-3 rounded-xl bg-pn-darkest border border-pn-purple/20 text-white text-sm placeholder-gray-500 focus:outline-none focus:border-pn-purple"
          />
          <button type="submit" disabled={issuing || !name.trim()} className={primaryButton}>
            <FaPlus /> {issuing ? 'Issuing...' : 'Issue key'}
          </button>
        </form>

        {keyError && <p role="alert" className="mt-4 text-sm text-red-300">{keyError}</p>}

        {newKey && (
          <div className="mt-4 bg-green-500/10 border border-green-500/30 rounded-xl p-4">
            <p className="text-sm text-green-300 mb-3 break-words">
              <strong>Copy the key for &quot;{newKey.name}&quot; now.</strong> It won&apos;t be shown again. Send it privately.
            </p>
            <div className="flex flex-col sm:flex-row gap-3">
              <input
                type="text"
                readOnly
                value={newKey.key}
                aria-label="New API key"
                onFocus={(e) => e.target.select()}
                className="flex-1 min-w-0 px-4 py-2.5 rounded-xl bg-pn-darkest border border-green-500/30 text-white text-xs font-mono focus:outline-none"
              />
              <button
                onClick={handleCopy}
                className="flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl border border-green-500/30 text-green-300 text-sm font-bold hover:bg-green-500/10 transition-all"
              >
                {copied ? <><FaCheckCircle /> Copied</> : <><FaCopy /> Copy</>}
              </button>
              <button
                onClick={() => setNewKey(null)}
                className="px-4 py-2.5 rounded-xl text-gray-300 text-sm hover:text-white transition-all"
              >
                Done
              </button>
            </div>
          </div>
        )}
      </section>

      {/* Keys */}
      <h2 className="text-lg font-bold text-white mb-3 font-poppins">
        Keys <span className="text-gray-400 text-sm font-normal">({activeCount} active)</span>
      </h2>
      {keys.length === 0 ? (
        <div className="bg-pn-card rounded-2xl border border-pn-purple/20 p-8 sm:p-12 text-center">
          <FaKey className="text-4xl text-gray-500 mx-auto mb-4" />
          <p className="text-gray-400 text-base sm:text-lg">{loadError ? 'Keys could not be loaded.' : 'No keys issued yet.'}</p>
        </div>
      ) : (
        <div className="space-y-3">
          {keys.map((k) => (
            <div
              key={k.id}
              className={`bg-pn-card rounded-2xl border border-pn-purple/20 p-4 flex items-center justify-between gap-4 ${k.revoked_at ? 'opacity-60' : ''}`}
            >
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2 mb-1">
                  <h3 className="text-base font-bold text-white break-words min-w-0">{k.name}</h3>
                  <code className="text-xs text-gray-400">{k.key_prefix}…</code>
                  {k.revoked_at && (
                    <span className="text-xs font-bold px-2.5 py-0.5 rounded-full bg-red-500/20 text-red-300 border border-red-500/30">Revoked</span>
                  )}
                </div>
                <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-gray-400">
                  <span>Last used: {formatDate(k.last_used_at)}</span>
                  <span>Issued: {formatDate(k.created_at)}{k.created_by && ` by ${k.created_by}`}</span>
                  {k.revoked_at && <span>Revoked: {formatDate(k.revoked_at)}</span>}
                </div>
              </div>
              {!k.revoked_at && (
                <button
                  onClick={() => handleRevoke(k)}
                  className="flex items-center gap-2 px-4 py-2.5 rounded-xl border border-red-500/20 text-gray-300 text-sm hover:text-red-400 hover:border-red-500/50 transition-all flex-shrink-0"
                >
                  <FaBan /> Revoke
                </button>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
