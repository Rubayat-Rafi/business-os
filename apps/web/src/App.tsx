import { useEffect, useState } from "react";
import type { EffectiveFieldDefinition } from "@businessos/shared";
import { toFieldInputDescriptors } from "@businessos/ui";

const API_BASE = "/api/v1";

interface MeResponse {
  user: { id: string; email: string; displayName: string; isPlatformAdmin: boolean };
  activeOrganizationId: string | null;
  activeRole: string | null;
  accessibleLocations: Array<{ id: string; code: string; name: string; inventoryAuthorityMode: string }>;
}

export function App() {
  const [token, setToken] = useState<string>("");
  const [email, setEmail] = useState("owner@summit-synth.local");
  const [password, setPassword] = useState("BusinessOS-Dev-2026!");
  const [me, setMe] = useState<MeResponse | null>(null);
  const [fields, setFields] = useState<EffectiveFieldDefinition[]>([]);
  const [statusMessage, setStatusMessage] = useState<string>("");

  async function login(e: React.FormEvent) {
    e.preventDefault();
    setStatusMessage("Signing in...");
    const res = await fetch(`${API_BASE}/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, password }),
    });
    const data = await res.json();
    if (!res.ok) {
      setStatusMessage(`Login failed: ${data.message ?? res.statusText}`);
      return;
    }
    setToken(data.accessToken);
    setStatusMessage("Authenticated");
  }

  useEffect(() => {
    if (!token) return;
    (async () => {
      const meRes = await fetch(`${API_BASE}/me`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (meRes.ok) {
        const meJson = (await meRes.json()) as MeResponse;
        setMe(meJson);
      }
      const schemaRes = await fetch(`${API_BASE}/modules/fuel_delivery/schema`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (schemaRes.ok) {
        const schemaJson = await schemaRes.json();
        setFields(schemaJson.fields ?? []);
      }
    })();
  }, [token]);

  const descriptors = toFieldInputDescriptors(fields);

  return (
    <main style={{ fontFamily: "system-ui, sans-serif", maxWidth: 880, margin: "2rem auto", padding: "0 1rem" }}>
      <header style={{ borderBottom: "1px solid #d1d5db", paddingBottom: "1rem", marginBottom: "1.5rem" }}>
        <h1 style={{ margin: 0 }}>BusinessOS — Step 1 Foundation Console</h1>
        <p style={{ color: "#4b5563", margin: "0.25rem 0 0" }}>
          Multi-tenant verification UI (synthetic fixtures &amp; mock integrations only)
        </p>
      </header>

      {!token ? (
        <form onSubmit={login} style={{ display: "grid", gap: "0.75rem", maxWidth: 380 }}>
          <label>
            Email
            <input
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              style={{ display: "block", width: "100%", padding: "0.5rem" }}
            />
          </label>
          <label>
            Password
            <input
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              style={{ display: "block", width: "100%", padding: "0.5rem" }}
            />
          </label>
          <button type="submit" style={{ padding: "0.6rem 1rem", cursor: "pointer" }}>
            Sign in
          </button>
          {statusMessage && <p>{statusMessage}</p>}
        </form>
      ) : (
        <section style={{ display: "grid", gap: "1.25rem" }}>
          <div style={{ background: "#f9fafb", padding: "1rem", borderRadius: 8, border: "1px solid #e5e7eb" }}>
            <strong>Signed in:</strong> {me?.user.displayName} ({me?.user.email}) ·{" "}
            <span>Role: {me?.activeRole ?? (me?.user.isPlatformAdmin ? "platform_admin" : "none")}</span>
            <button
              type="button"
              onClick={() => {
                setToken("");
                setMe(null);
              }}
              style={{ marginLeft: "1rem" }}
            >
              Sign out
            </button>
          </div>

          <div>
            <h2>Accessible Store Locations ({me?.accessibleLocations.length ?? 0})</h2>
            <ul>
              {me?.accessibleLocations.map((loc) => (
                <li key={loc.id}>
                  <strong>{loc.code}</strong> — {loc.name} (Inventory mode: <code>{loc.inventoryAuthorityMode}</code>)
                </li>
              ))}
            </ul>
          </div>

          <div>
            <h2>Published Custom Fields (fuel_delivery)</h2>
            {descriptors.length === 0 ? (
              <p>No active custom fields visible for current scope.</p>
            ) : (
              <ul>
                {descriptors.map((d) => (
                  <li key={d.key}>
                    <strong>{d.label}</strong> (<code>{d.key}</code>, type: {d.inputType}, readOnly:{" "}
                    {String(d.readOnly)})
                  </li>
                ))}
              </ul>
            )}
          </div>
        </section>
      )}
    </main>
  );
}
