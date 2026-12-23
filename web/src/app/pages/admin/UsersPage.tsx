import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { del, get, patch, post } from '../../api.js';
import { useMe } from '../../auth.js';
import { ErrorNote } from '../../components/ErrorNote.js';
import { Field, SelectField } from '../../components/Field.js';
import { useFormat } from '../../useFormat.js';

type Role = 'admin' | 'viewer';

interface UserRow {
  id: string;
  username: string;
  role: Role;
  twoFactorEnabled: boolean;
  mustChangePassword: boolean;
  createdAt: string;
  lastLoginAt: string | null;
}

/** A one-time password, shown once. */
interface Issued {
  user: UserRow;
  password: string;
}

/**
 * Admin → Users: admins and viewers (SPEC: Access). New and reset accounts get a one-time
 * password that must be changed at the first sign-in. What a viewer may see or edit is set on
 * each board. Nobody changes their own account here, so there's always an admin left.
 */
export function UsersPage() {
  const { t } = useTranslation();
  const fmt = useFormat();
  const qc = useQueryClient();
  const myId = useMe().data?.user.id;
  const list = useQuery({
    queryKey: ['users'],
    queryFn: () => get<{ items: UserRow[] }>('/users'),
  });
  const refresh = () => void qc.invalidateQueries({ queryKey: ['users'] });
  const [adding, setAdding] = useState(false);
  const [issued, setIssued] = useState<Issued | null>(null);
  const [removing, setRemoving] = useState<UserRow | null>(null);
  const [changing, setChanging] = useState<UserRow | null>(null);
  const change = useMutation({
    mutationFn: (u: UserRow) =>
      patch<UserRow>(`/users/${u.id}`, { role: u.role === 'admin' ? 'viewer' : 'admin' }),
    onSuccess: () => {
      setChanging(null);
      refresh();
    },
  });
  const reset = useMutation({
    mutationFn: (id: string) => post<Issued>(`/users/${id}/reset-password`),
    onSuccess: (r) => {
      setIssued(r);
      refresh();
    },
  });
  const remove = useMutation({
    mutationFn: (id: string) => del(`/users/${id}`),
    onSuccess: () => {
      setRemoving(null);
      refresh();
    },
  });

  return (
    <div className="colony-stack">
      <div className="colony-row page-head">
        <h2>{t('users.title')}</h2>
        <colony-button variant="primary" size="sm" onClick={() => setAdding(true)}>
          <colony-icon name="plus" size={14}></colony-icon>
          {t('users.add')}
        </colony-button>
      </div>
      <p className="colony-muted">{t('users.intro')}</p>
      <ErrorNote error={list.error ?? reset.error} />
      <div className="table-wrap">
        <table className="data-table">
          <thead>
            <tr>
              <th>{t('users.username')}</th>
              <th>{t('users.role')}</th>
              <th>{t('users.lastLogin')}</th>
              <th className="end">{t('users.actions')}</th>
            </tr>
          </thead>
          <tbody>
            {(list.data?.items ?? []).map((u) => (
              <tr key={u.id} data-user={u.username}>
                <td>
                  <strong>{u.username}</strong>
                  {u.id === myId ? (
                    <small className="colony-muted"> · {t('users.you')}</small>
                  ) : null}
                  {u.twoFactorEnabled ? (
                    <small className="colony-muted"> · {t('users.twoFactor')}</small>
                  ) : null}
                  {u.mustChangePassword ? (
                    <small className="colony-muted"> · {t('users.pending')}</small>
                  ) : null}
                </td>
                <td>{t(`users.roles.${u.role}`)}</td>
                <td>{u.lastLoginAt ? fmt.relative(u.lastLoginAt) : t('users.never')}</td>
                <td className="end">
                  {myId !== undefined && u.id !== myId ? (
                    <div className="colony-row row-end">
                      <colony-button
                        size="sm"
                        variant="ghost"
                        onClick={() => {
                          change.reset();
                          setChanging(u);
                        }}
                      >
                        {t(u.role === 'admin' ? 'users.makeViewer' : 'users.makeAdmin')}
                      </colony-button>
                      <colony-button
                        size="sm"
                        variant="ghost"
                        loading={(reset.isPending && reset.variables === u.id) || undefined}
                        onClick={() => reset.mutate(u.id)}
                      >
                        {t('users.resetPassword')}
                      </colony-button>
                      <colony-button
                        size="sm"
                        variant="ghost"
                        onClick={() => {
                          remove.reset();
                          setRemoving(u);
                        }}
                      >
                        {t('users.remove')}
                      </colony-button>
                    </div>
                  ) : (
                    <small className="colony-muted">{t('users.selfHint')}</small>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {adding ? (
        <AddUserDialog
          onClose={() => setAdding(false)}
          onCreated={(r) => {
            setAdding(false);
            setIssued(r);
            refresh();
          }}
        />
      ) : null}
      {issued ? <IssuedDialog issued={issued} onClose={() => setIssued(null)} /> : null}
      {changing ? (
        <colony-modal
          open
          heading={t(changing.role === 'admin' ? 'users.makeViewerTitle' : 'users.makeAdminTitle', {
            name: changing.username,
          })}
          oncolony-close={() => setChanging(null)}
        >
          <div className="colony-stack">
            <p>{t(changing.role === 'admin' ? 'users.makeViewerBody' : 'users.makeAdminBody')}</p>
            <ErrorNote error={change.error} />
            <div className="colony-row">
              <colony-button
                variant="primary"
                loading={change.isPending || undefined}
                onClick={() => change.mutate(changing)}
              >
                {t(changing.role === 'admin' ? 'users.makeViewer' : 'users.makeAdmin')}
              </colony-button>
              <colony-button variant="ghost" onClick={() => setChanging(null)}>
                {t('common.cancel')}
              </colony-button>
            </div>
          </div>
        </colony-modal>
      ) : null}
      {removing ? (
        <colony-modal
          open
          heading={t('users.removeTitle', { name: removing.username })}
          oncolony-close={() => setRemoving(null)}
        >
          <div className="colony-stack">
            <p>{t(removing.role === 'admin' ? 'users.removeAdminBody' : 'users.removeBody')}</p>
            <ErrorNote error={remove.error} />
            <div className="colony-row">
              <colony-button
                variant="danger"
                loading={remove.isPending || undefined}
                onClick={() => remove.mutate(removing.id)}
              >
                {t('users.remove')}
              </colony-button>
              <colony-button variant="ghost" onClick={() => setRemoving(null)}>
                {t('common.cancel')}
              </colony-button>
            </div>
          </div>
        </colony-modal>
      ) : null}
    </div>
  );
}

function AddUserDialog({
  onClose,
  onCreated,
}: {
  onClose: () => void;
  onCreated: (r: Issued) => void;
}) {
  const { t } = useTranslation();
  const [username, setUsername] = useState('');
  const [role, setRole] = useState<Role>('viewer');
  const create = useMutation({
    mutationFn: () => post<Issued>('/users', { username, role }),
    onSuccess: onCreated,
  });
  return (
    <colony-modal open heading={t('users.addTitle')} oncolony-close={onClose}>
      <form
        className="colony-stack"
        onSubmit={(e) => {
          e.preventDefault();
          create.mutate();
        }}
      >
        <p className="colony-muted">{t('users.addIntro')}</p>
        <Field
          label={t('users.username')}
          hint={t('users.usernameHint')}
          value={username}
          autoComplete="off"
          maxLength={32}
          required
          onChange={(e) => setUsername(e.target.value)}
        />
        <SelectField
          label={t('users.role')}
          value={role}
          onChange={(v) => setRole(v as Role)}
          options={(['viewer', 'admin'] as const).map((r) => ({
            value: r,
            label: t(`users.roles.${r}`),
          }))}
          hint={t(`users.roleHints.${role}`)}
        />
        <ErrorNote error={create.error} />
        <div className="colony-row">
          <colony-button type="submit" variant="primary" loading={create.isPending || undefined}>
            {t('users.create')}
          </colony-button>
          <colony-button variant="ghost" onClick={onClose}>
            {t('common.cancel')}
          </colony-button>
        </div>
      </form>
    </colony-modal>
  );
}

function IssuedDialog({ issued, onClose }: { issued: Issued; onClose: () => void }) {
  const { t } = useTranslation();
  const [copied, setCopied] = useState(false);
  return (
    <colony-modal open heading={t('users.issuedTitle')} oncolony-close={onClose}>
      <div className="colony-stack">
        <p>{t('users.issuedBody', { name: issued.user.username })}</p>
        <div className="colony-row one-time-password">
          <code data-testid="one-time-password">{issued.password}</code>
          <colony-button
            size="sm"
            variant="ghost"
            onClick={() =>
              void navigator.clipboard?.writeText(issued.password).then(() => setCopied(true))
            }
          >
            <colony-icon name={copied ? 'check' : 'copy'} size={14}></colony-icon>{' '}
            {copied ? t('board.kiosk.copied') : t('users.copy')}
          </colony-button>
        </div>
        <p className="colony-muted">{t('users.issuedHint')}</p>
        <div className="colony-row">
          <colony-button variant="primary" onClick={onClose}>
            {t('users.done')}
          </colony-button>
        </div>
      </div>
    </colony-modal>
  );
}
