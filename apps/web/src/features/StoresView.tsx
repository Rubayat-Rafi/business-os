import { useCallback, useEffect, useState } from "react";
import { Building2, MapPin, Pencil, Plus, Trash2, UserPlus } from "lucide-react";
import { apiRequest, errorText } from "../api.ts";
import { Badge, Empty, Sheet, TableSkeleton, storeLabel } from "../components/ui.tsx";

interface StoreRow {
  id: string;
  code: string;
  name: string;
  address: string | null;
  timezone: string;
  locationType: string;
  inventoryAuthorityMode: string;
  status: string;
}

interface MemberRow {
  userId: string;
  role: string;
  email: string;
  displayName: string;
  locationIds?: string[];
  locations?: Array<{ id: string; code: string; name: string }>;
}

const TIMEZONES = [
  "America/Chicago",
  "America/New_York",
  "America/Denver",
  "America/Los_Angeles",
  "America/Phoenix",
  "America/Anchorage",
  "Pacific/Honolulu",
  "UTC",
];

const STORE_TYPES = [
  { key: "gas_convenience", label: "Gas & Convenience" },
  { key: "convenience", label: "Convenience Store" },
  { key: "liquor_retail", label: "Liquor & Wine Retail" },
  { key: "grocery", label: "Grocery / Market" },
  { key: "warehouse", label: "Warehouse / Depot" },
  { key: "office", label: "Office" },
];

const ROLES = [
  { key: "org_owner", label: "Org Owner (all stores)" },
  { key: "regional_manager", label: "Regional Manager" },
  { key: "store_manager", label: "Store Manager" },
  { key: "reviewer_accountant", label: "Accountant / Reviewer" },
  { key: "employee", label: "Employee" },
];

export function StoresView({
  token,
  activeRole,
  isPlatformAdmin,
  onLocationsChanged,
}: {
  token: string;
  activeRole: string | null;
  isPlatformAdmin: boolean;
  onLocationsChanged: () => void;
}) {
  const [stores, setStores] = useState<StoreRow[]>([]);
  const [members, setMembers] = useState<MemberRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [storeSheet, setStoreSheet] = useState<{ open: boolean; store: StoreRow | null }>({ open: false, store: null });
  const [memberSheet, setMemberSheet] = useState<{ open: boolean; member: MemberRow | null }>({ open: false, member: null });
  const [deletingUserId, setDeletingUserId] = useState<string | null>(null);

  const canCreateStore = activeRole === "org_owner" || isPlatformAdmin;
  const canEditStore = activeRole === "org_owner" || activeRole === "regional_manager" || isPlatformAdmin;
  const canManageUsers = activeRole === "org_owner" || isPlatformAdmin;

  const load = useCallback(async () => {
    try {
      const [locs, mems] = await Promise.all([
        apiRequest<StoreRow[]>("/locations", { token }),
        apiRequest<MemberRow[]>("/organizations/members", { token }).catch(() => [] as MemberRow[]),
      ]);
      setStores(locs);
      setMembers(mems);
      setError("");
    } catch (err) {
      setError(errorText(err));
    } finally {
      setLoading(false);
    }
  }, [token]);

  useEffect(() => {
    void load();
  }, [load]);

  async function removeMember(m: MemberRow) {
    if (m.role === "org_owner") return;
    if (!window.confirm(`Remove ${m.displayName} (${m.email}) from this organization?`)) return;
    setError("");
    setMessage("");
    setDeletingUserId(m.userId);
    try {
      await apiRequest(`/organizations/members/${m.userId}`, { token, method: "DELETE" });
      setMessage(`Removed ${m.displayName} from Team & Store Access.`);
      await load();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setDeletingUserId(null);
    }
  }

  return (
    <div>
      <div className="page-header">
        <div>
          <h1 className="page-title">Stores &amp; Team Access</h1>
          <p className="page-subtitle">
            Create and manage store locations, and assign which stores each manager or team member can access.
          </p>
        </div>
        <div className="page-actions">
          {canManageUsers && (
            <button type="button" className="btn btn-sm" onClick={() => setMemberSheet({ open: true, member: null })}>
              <UserPlus />
              Invite / Assign user
            </button>
          )}
          {canCreateStore && (
            <button
              type="button"
              className="btn btn-primary btn-sm"
              onClick={() => setStoreSheet({ open: true, store: null })}
            >
              <Plus />
              Add store
            </button>
          )}
        </div>
      </div>

      {message && (
        <div role="status" className="alert-banner ok">
          {message}
        </div>
      )}
      {error && (
        <div role="alert" className="alert-banner error">
          {error}
        </div>
      )}

      <div className="card flush">
        <div className="card-header">
          <div className="row" style={{ flexWrap: "nowrap" }}>
            <Building2 size={18} color="var(--primary)" />
            <div>
              <h3 className="card-title">Stores ({stores.length})</h3>
              <p className="card-sub">New stores appear immediately in every store selector across the app.</p>
            </div>
          </div>
        </div>
        {loading && stores.length === 0 ? (
          <TableSkeleton columns={6} rows={4} />
        ) : stores.length === 0 ? (
          <Empty title="No stores yet">
            {canCreateStore ? 'Click "Add store" above to create your first store.' : "Ask the owner to add a store."}
          </Empty>
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Code</th>
                  <th>Store Name</th>
                  <th>Address</th>
                  <th>Timezone</th>
                  <th>Inventory Mode</th>
                  {canEditStore && <th />}
                </tr>
              </thead>
              <tbody>
                {stores.map((s) => (
                  <tr key={s.id}>
                    <td>
                      <span className="store-tag">{s.code}</span>
                    </td>
                    <td style={{ fontWeight: 550 }}>{s.name}</td>
                    <td className="small muted">{s.address || "Not set"}</td>
                    <td className="small">{s.timezone}</td>
                    <td>
                      <Badge tone={s.inventoryAuthorityMode === "external_authority" ? "info" : "ok"}>
                        {s.inventoryAuthorityMode === "external_authority" ? "POS authority" : "BusinessOS ledger"}
                      </Badge>
                    </td>
                    {canEditStore && (
                      <td className="table-actions">
                        <button
                          type="button"
                          className="btn btn-sm btn-ghost"
                          onClick={() => setStoreSheet({ open: true, store: s })}
                        >
                          <Pencil />
                          Edit
                        </button>
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {canManageUsers && (
        <div className="card flush">
          <div className="card-header">
            <div className="row" style={{ flexWrap: "nowrap" }}>
              <MapPin size={18} color="var(--primary)" />
              <div>
                <h3 className="card-title">Team &amp; Store Access ({members.length})</h3>
                <p className="card-sub">Assign managers, accountants, and employees to specific stores.</p>
              </div>
            </div>
          </div>
          {loading && members.length === 0 ? (
            <TableSkeleton columns={5} rows={4} />
          ) : members.length === 0 ? (
            <Empty title="No team members yet" />
          ) : (
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Name</th>
                    <th>Email</th>
                    <th>Role</th>
                    <th>Assigned Stores</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {members.map((m) => (
                    <tr key={m.userId}>
                      <td style={{ fontWeight: 550 }}>{m.displayName}</td>
                      <td className="small muted">{m.email}</td>
                      <td>
                        <Badge tone={m.role === "org_owner" ? "ok" : "info"}>{m.role.replace(/_/g, " ")}</Badge>
                      </td>
                      <td>
                        {m.role === "org_owner" ? (
                          <span className="small muted">All stores</span>
                        ) : (m.locations ?? []).length === 0 ? (
                          <span className="small muted">None assigned</span>
                        ) : (
                          <div className="row" style={{ gap: "0.35rem" }}>
                            {(m.locations ?? []).map((loc) => (
                              <span key={loc.id} className="store-tag">
                                {loc.code}
                              </span>
                            ))}
                          </div>
                        )}
                      </td>
                      <td className="table-actions">
                        <div className="row" style={{ justifyContent: "flex-end", flexWrap: "nowrap" }}>
                          <button
                            type="button"
                            className="btn btn-sm btn-ghost"
                            onClick={() => setMemberSheet({ open: true, member: m })}
                          >
                            <Pencil />
                            Assign stores
                          </button>
                          {m.role !== "org_owner" && (
                            <button
                              type="button"
                              className="btn btn-sm btn-ghost"
                              style={{ color: "var(--danger-text)" }}
                              disabled={deletingUserId === m.userId}
                              onClick={() => void removeMember(m)}
                            >
                              <Trash2 />
                              {deletingUserId === m.userId ? "Removing..." : "Delete"}
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {storeSheet.open && (
        <StoreFormSheet
          token={token}
          store={storeSheet.store}
          isPlatformAdmin={isPlatformAdmin}
          onClose={() => setStoreSheet({ open: false, store: null })}
          onSaved={(msg) => {
            setStoreSheet({ open: false, store: null });
            setMessage(msg);
            void load();
            onLocationsChanged();
          }}
        />
      )}

      {memberSheet.open && (
        <MemberAccessSheet
          token={token}
          member={memberSheet.member}
          stores={stores}
          onClose={() => setMemberSheet({ open: false, member: null })}
          onSaved={(msg) => {
            setMemberSheet({ open: false, member: null });
            setMessage(msg);
            void load();
          }}
        />
      )}
    </div>
  );
}

function StoreFormSheet({
  token,
  store,
  isPlatformAdmin,
  onClose,
  onSaved,
}: {
  token: string;
  store: StoreRow | null;
  isPlatformAdmin: boolean;
  onClose: () => void;
  onSaved: (msg: string) => void;
}) {
  const [code, setCode] = useState(store?.code ?? "");
  const [name, setName] = useState(store?.name ?? "");
  const [address, setAddress] = useState(store?.address ?? "");
  const [timezone, setTimezone] = useState(store?.timezone ?? "America/Chicago");
  const [locationType, setLocationType] = useState(store?.locationType ?? "gas_convenience");
  const [inventoryMode, setInventoryMode] = useState(store?.inventoryAuthorityMode ?? "businessos_ledger");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  async function save() {
    setError("");
    const cleanCode = code.trim().toUpperCase();
    if (!store && !/^[A-Z0-9_-]{2,24}$/.test(cleanCode)) {
      setError("Store code must be 2–24 characters using A–Z, 0–9, - or _ (e.g. SM-05).");
      return;
    }
    if (name.trim().length < 2) {
      setError("Enter a store name (at least 2 characters).");
      return;
    }
    setSaving(true);
    try {
      if (store) {
        await apiRequest(`/locations/${store.id}`, {
          token,
          method: "PATCH",
          body: {
            name: name.trim(),
            address: address.trim(),
            timezone,
            ...(isPlatformAdmin ? { inventoryAuthorityMode: inventoryMode } : {}),
          },
        });
        onSaved(`Updated ${store.code} · ${name.trim()}.`);
      } else {
        const created = await apiRequest<StoreRow>("/locations", {
          token,
          method: "POST",
          body: {
            code: cleanCode,
            name: name.trim(),
            ...(address.trim() ? { address: address.trim() } : {}),
            timezone,
            locationType,
            inventoryAuthorityMode: inventoryMode,
          },
        });
        onSaved(`Store ${created.code} · ${created.name} created and added to all store dropdowns.`);
      }
    } catch (err) {
      setError(errorText(err));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Sheet
      title={store ? `Edit ${store.code}` : "Add a store"}
      subtitle={store ? "Update store details." : "Once saved, this store appears in every store dropdown."}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <button type="button" className="btn btn-primary" disabled={saving} onClick={() => void save()}>
            {saving ? "Saving..." : store ? "Save changes" : "Create store"}
          </button>
        </>
      }
    >
      {error && (
        <div role="alert" className="alert-banner error" style={{ margin: 0 }}>
          {error}
        </div>
      )}
      <div className="form-grid">
        <label>
          Store code
          <input
            value={code}
            onChange={(e) => setCode(e.target.value.toUpperCase())}
            placeholder="SM-05"
            disabled={Boolean(store)}
            required
          />
        </label>
        <label>
          Store name
          <input
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Star Mike #05 Airline"
            required
          />
        </label>
      </div>
      <label>
        Address
        <input value={address} onChange={(e) => setAddress(e.target.value)} placeholder="Optional street address" />
      </label>
      <div className="form-grid">
        <label>
          Timezone
          <select value={timezone} onChange={(e) => setTimezone(e.target.value)}>
            {(store?.timezone && !TIMEZONES.includes(store.timezone) ? [store.timezone, ...TIMEZONES] : TIMEZONES).map((tz) => (
              <option key={tz} value={tz}>
                {tz}
              </option>
            ))}
          </select>
        </label>
        {!store && (
          <label>
            Store type
            <select value={locationType} onChange={(e) => setLocationType(e.target.value)}>
              {STORE_TYPES.map((t) => (
                <option key={t.key} value={t.key}>
                  {t.label}
                </option>
              ))}
            </select>
          </label>
        )}
      </div>
      {(!store || isPlatformAdmin) && (
        <label>
          Inventory authority mode
          <select value={inventoryMode} onChange={(e) => setInventoryMode(e.target.value)}>
            <option value="businessos_ledger">BusinessOS Ledger (counts &amp; receipts managed here)</option>
            <option value="external_authority">External POS Authority (counts synced from register)</option>
          </select>
        </label>
      )}
    </Sheet>
  );
}

function MemberAccessSheet({
  token,
  member,
  stores,
  onClose,
  onSaved,
}: {
  token: string;
  member: MemberRow | null;
  stores: StoreRow[];
  onClose: () => void;
  onSaved: (msg: string) => void;
}) {
  const [email, setEmail] = useState(member?.email ?? "");
  const [displayName, setDisplayName] = useState(member?.displayName ?? "");
  const [role, setRole] = useState(member?.role ?? "store_manager");
  const [password, setPassword] = useState("");
  const [selectedStoreIds, setSelectedStoreIds] = useState<string[]>(member?.locationIds ?? []);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  function toggleStore(id: string) {
    setSelectedStoreIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  }

  async function save() {
    setError("");
    if (!/^\S+@\S+\.\S+$/.test(email.trim())) return setError("Enter a valid email address.");
    if (displayName.trim().length < 2) return setError("Enter the person's full name.");
    if (!member && password.length < 10) return setError("Temporary password must be at least 10 characters.");
    if (role !== "org_owner" && selectedStoreIds.length === 0) {
      return setError("Select at least one store for this role.");
    }
    setSaving(true);
    try {
      await apiRequest("/memberships/invite", {
        token,
        method: "POST",
        body: {
          email: email.trim(),
          displayName: displayName.trim(),
          role,
          temporaryPassword: password || "TempPass-2026!",
          locationIds: role === "org_owner" ? [] : selectedStoreIds,
        },
      });
      onSaved(member ? `Updated store access for ${displayName.trim()}.` : `Invited ${displayName.trim()}.`);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Sheet
      title={member ? `Assign stores for ${member.displayName}` : "Invite user & assign stores"}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <button type="button" className="btn btn-primary" disabled={saving} onClick={() => void save()}>
            {saving ? "Saving..." : "Save access"}
          </button>
        </>
      }
    >
      {error && (
        <div role="alert" className="alert-banner error" style={{ margin: 0 }}>
          {error}
        </div>
      )}
      <div className="form-grid">
        <label>
          Full name
          <input value={displayName} onChange={(e) => setDisplayName(e.target.value)} disabled={Boolean(member)} required />
        </label>
        <label>
          Email
          <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} disabled={Boolean(member)} required />
        </label>
      </div>
      <div className="form-grid">
        <label>
          Role
          <select value={role} onChange={(e) => setRole(e.target.value)}>
            {ROLES.map((r) => (
              <option key={r.key} value={r.key}>
                {r.label}
              </option>
            ))}
          </select>
        </label>
        {!member && (
          <label>
            Temporary password
            <input
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="At least 10 characters"
              required
            />
          </label>
        )}
      </div>

      {role !== "org_owner" && (
        <div>
          <p className="section-label" style={{ marginTop: 0 }}>
            Assigned stores
          </p>
          <div className="stack" style={{ gap: "0.45rem" }}>
            {stores.map((s) => (
              <label key={s.id} className="checkbox-label" style={{ fontWeight: 500 }}>
                <input
                  type="checkbox"
                  checked={selectedStoreIds.includes(s.id)}
                  onChange={() => toggleStore(s.id)}
                />
                <span>{storeLabel(s)}</span>
              </label>
            ))}
          </div>
        </div>
      )}
    </Sheet>
  );
}
