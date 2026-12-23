import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useId, useState, type FormEvent, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { get, post, put } from '../../api.js';
import { useMe, useSignInOptions } from '../../auth.js';
import { ErrorNote } from '../../components/ErrorNote.js';
import { Field, SelectField } from '../../components/Field.js';
import { useFormat } from '../../useFormat.js';

export const METHODS = ['cloudflare-access', 'ldap', 'radius'] as const;
export type Method = (typeof METHODS)[number];

type Values = Record<string, string | number | boolean>;
interface MethodRow {
  method: Method;
  enabled: boolean;
  config: Values | null;
  hasSecret: boolean;
}
interface Person {
  method: Method;
  subject: string;
  userId: string;
  username: string;
  lastUsedAt: string | null;
}
interface Overview {
  methods: MethodRow[];
  people: Person[];
}

const DEFAULTS: Record<Method, Values> = {
  'cloudflare-access': { teamDomain: '', audience: '', trustMfa: false, createViewers: false },
  ldap: {
    url: '',
    baseDn: '',
    bindDn: '',
    usernameAttribute: 'sAMAccountName',
    groupDn: '',
    caCert: '',
    createViewers: false,
  },
  radius: { host: '', port: 1812, timeoutSec: 10, trustMfa: false, createViewers: false },
};
/** Text fields in the order they're shown; `optional` ones may stay empty. */
const FIELDS: Record<
  Method,
  { key: string; type?: 'number' | 'pem'; optional?: true; min?: number; max?: number }[]
> = {
  'cloudflare-access': [{ key: 'teamDomain' }, { key: 'audience' }],
  ldap: [
    { key: 'url' },
    { key: 'baseDn' },
    { key: 'bindDn' },
    { key: 'usernameAttribute' },
    { key: 'groupDn', optional: true },
    { key: 'caCert', type: 'pem', optional: true },
  ],
  radius: [
    { key: 'host' },
    { key: 'port', type: 'number', min: 1, max: 65535 },
    { key: 'timeoutSec', type: 'number', min: 3, max: 60 },
  ],
};
const HAS_SECRET: Record<Method, boolean> = {
  'cloudflare-access': false,
  ldap: true,
  radius: true,
};

/**
 * Settings → Sign-in methods (admin): Cloudflare Access, LDAP and RADIUS next to Colony's own
 * passwords, and which account each outside person signs in to. Guide: docs/SIGN_IN.md.
 */
export function SignInMethods() {
  const { t } = useTranslation();
  const data = useQuery({
    queryKey: ['sign-in-methods'],
    queryFn: () => get<Overview>('/auth/sign-in-methods'),
  });
  return (
    <div className="colony-stack">
      <p className="colony-muted">{t('signInMethods.intro')}</p>
      <ErrorNote error={data.error} />
      {data.data ? (
        <>
          {data.data.methods.map((m) => (
            <MethodCard key={m.method} row={m} />
          ))}
          <PeopleCard data={data.data} />
        </>
      ) : null}
    </div>
  );
}

function MethodCard({ row }: { row: MethodRow }) {
  const { t } = useTranslation();
  const [editing, setEditing] = useState(false);
  const m = row.method;
  return (
    <colony-card heading={t(`signInMethods.${m}.title`)} status={row.enabled ? 'up' : 'unknown'}>
      <div className="colony-stack" data-method={m}>
        <p className="colony-muted" style={{ margin: 0 }}>
          {t(`signInMethods.${m}.intro`)}
        </p>
        {editing ? (
          <MethodForm row={row} onDone={() => setEditing(false)} />
        ) : (
          <div className="colony-row">
            <colony-badge tone={row.enabled ? 'up' : 'neutral'}>
              {t(row.enabled ? 'signInMethods.on' : 'signInMethods.off')}
            </colony-badge>
            <colony-button size="sm" onClick={() => setEditing(true)}>
              {t(row.config ? 'signInMethods.change' : 'signInMethods.setUp')}
            </colony-button>
          </div>
        )}
      </div>
    </colony-card>
  );
}

function MethodForm({ row, onDone }: { row: MethodRow; onDone: () => void }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const m = row.method;
  const [values, setValues] = useState<Values>({ ...DEFAULTS[m], ...row.config });
  const [enabled, setEnabled] = useState(row.config ? row.enabled : true);
  const [secret, setSecret] = useState('');
  const [person, setPerson] = useState({ username: '', password: '' });
  const set = (key: string, v: string | number | boolean) => {
    test.reset();
    setValues((old) => ({ ...old, [key]: v }));
  };

  const body = () => {
    const config = { ...values };
    for (const f of FIELDS[m]) if (f.type === 'number') config[f.key] = Number(values[f.key]);
    return { config, ...(secret ? { secret } : {}) };
  };
  const test = useMutation({
    mutationFn: () =>
      post<{ subject: string | null }>(`/auth/sign-in-methods/${m}/test`, {
        ...body(),
        person: HAS_SECRET[m] && person.username ? person : null,
      }),
  });
  const save = useMutation({
    mutationFn: () => put(`/auth/sign-in-methods/${m}`, { ...body(), enabled }),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: ['sign-in-methods'] });
      void qc.invalidateQueries({ queryKey: ['sign-in-options'] });
      onDone();
    },
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    save.mutate();
  };
  const k = (key: string) => t(`signInMethods.${m}.${key}`);

  return (
    <form className="colony-stack" onSubmit={submit}>
      <Check label={t('signInMethods.enabled')} checked={enabled} onChange={setEnabled} />
      {FIELDS[m].map((f) =>
        f.type === 'pem' ? (
          <PemField
            key={f.key}
            label={k(f.key)}
            hint={k(`${f.key}Hint`)}
            value={String(values[f.key] ?? '')}
            onChange={(v) => set(f.key, v)}
          />
        ) : (
          <Field
            key={f.key}
            label={k(f.key)}
            hint={k(`${f.key}Hint`)}
            value={String(values[f.key] ?? '')}
            type={f.type === 'number' ? 'number' : 'text'}
            min={f.min}
            max={f.max}
            required={!f.optional}
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
            onChange={(e) => set(f.key, e.target.value)}
          />
        ),
      )}
      {HAS_SECRET[m] ? (
        <Field
          label={k('secret')}
          hint={row.hasSecret ? t('signInMethods.secretKept') : k('secretHint')}
          type="password"
          value={secret}
          required={!row.hasSecret}
          autoComplete="new-password"
          onChange={(e) => {
            test.reset();
            setSecret(e.target.value);
          }}
        />
      ) : null}
      {'trustMfa' in values ? (
        <Check
          label={k('trustMfa')}
          hint={t('signInMethods.trustMfaHint')}
          checked={Boolean(values.trustMfa)}
          onChange={(v) => set('trustMfa', v)}
        />
      ) : null}
      <Check
        label={t('signInMethods.createViewers')}
        hint={t('signInMethods.createViewersHint')}
        checked={Boolean(values.createViewers)}
        onChange={(v) => set('createViewers', v)}
      />

      <fieldset className="sign-in-test colony-stack">
        <legend>{t('signInMethods.test')}</legend>
        <span className="colony-muted">{k('testHint')}</span>
        {HAS_SECRET[m] ? (
          <div className="colony-row sign-in-test-person">
            <Field
              label={t('login.username')}
              value={person.username}
              autoComplete="off"
              autoCapitalize="none"
              spellCheck={false}
              onChange={(e) => setPerson({ ...person, username: e.target.value })}
            />
            <Field
              label={t('login.password')}
              type="password"
              value={person.password}
              autoComplete="new-password"
              onChange={(e) => setPerson({ ...person, password: e.target.value })}
            />
          </div>
        ) : null}
        <div className="colony-row">
          <colony-button
            size="sm"
            loading={test.isPending || undefined}
            onClick={() => test.mutate()}
          >
            {t('signInMethods.runTest')}
          </colony-button>
          {test.data ? (
            <span role="status" className="colony-row">
              <colony-icon name="check" size={14}></colony-icon>
              {test.data.subject
                ? t('signInMethods.testPerson', { name: test.data.subject })
                : t('signInMethods.testOk')}
            </span>
          ) : null}
        </div>
        <ErrorNote error={test.error} />
      </fieldset>

      <ErrorNote error={save.error} />
      <div className="colony-row">
        <colony-button type="submit" variant="primary" loading={save.isPending || undefined}>
          {t('common.save')}
        </colony-button>
        <colony-button variant="ghost" onClick={onDone}>
          {t('common.cancel')}
        </colony-button>
      </div>
    </form>
  );
}

function PeopleCard({ data }: { data: Overview }) {
  const { t } = useTranslation();
  const fmt = useFormat();
  const qc = useQueryClient();
  const me = useMe();
  const options = useSignInOptions();
  const users = useQuery({
    queryKey: ['users'],
    queryFn: () => get<{ items: { id: string; username: string }[] }>('/users'),
  });
  const ready = data.methods.filter((m) => m.config);
  const [method, setMethod] = useState<Method | ''>('');
  const [subject, setSubject] = useState('');
  const [userId, setUserId] = useState('');
  const chosenMethod = method || ready[0]?.method || '';
  const chosenUser = userId || me.data?.user.id || '';

  const refresh = () => void qc.invalidateQueries({ queryKey: ['sign-in-methods'] });
  const link = useMutation({
    mutationFn: (p: { method: string; subject: string; userId: string }) =>
      post('/auth/sign-in-people', p),
    onSuccess: () => {
      setSubject('');
      refresh();
    },
  });
  const unlink = useMutation({
    mutationFn: (p: Person) =>
      post('/auth/sign-in-people/remove', { method: p.method, subject: p.subject }),
    onSuccess: refresh,
  });

  // Opened through Cloudflare Access with an address nobody uses yet: offer the obvious link.
  const access = options.data?.access;
  const email = access && 'email' in access ? access.email : null;
  const offer =
    email &&
    me.data &&
    !data.people.some((p) => p.method === 'cloudflare-access' && p.subject === email)
      ? email
      : null;

  if (!ready.length) return null;
  return (
    <colony-card heading={t('signInMethods.people')}>
      <div className="colony-stack">
        <p className="colony-muted" style={{ margin: 0 }}>
          {t('signInMethods.peopleIntro')}
        </p>
        {offer ? (
          <div className="callout">
            <colony-icon name="users" size={18}></colony-icon>
            <p>{t('signInMethods.offer', { email: offer })}</p>
            <colony-button
              size="sm"
              variant="primary"
              loading={link.isPending || undefined}
              onClick={() =>
                link.mutate({
                  method: 'cloudflare-access',
                  subject: offer,
                  userId: me.data!.user.id,
                })
              }
            >
              {t('signInMethods.offerLink', { name: me.data!.user.username })}
            </colony-button>
          </div>
        ) : null}
        {data.people.length ? (
          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>{t('signInMethods.person')}</th>
                  <th>{t('signInMethods.method')}</th>
                  <th>{t('signInMethods.account')}</th>
                  <th>{t('signInMethods.lastUsed')}</th>
                  <th></th>
                </tr>
              </thead>
              <tbody>
                {data.people.map((p) => (
                  <tr key={`${p.method} ${p.subject}`}>
                    <td>
                      <strong>{p.subject}</strong>
                    </td>
                    <td>{t(`signInMethods.${p.method}.title`)}</td>
                    <td>{p.username}</td>
                    <td>{p.lastUsedAt ? fmt.relative(p.lastUsedAt) : t('users.never')}</td>
                    <td className="end">
                      <colony-button
                        size="sm"
                        variant="ghost"
                        label={t('signInMethods.unlinkName', { name: p.subject })}
                        loading={(unlink.isPending && unlink.variables === p) || undefined}
                        onClick={() => unlink.mutate(p)}
                      >
                        {t('signInMethods.unlink')}
                      </colony-button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : null}
        <form
          className="colony-row sign-in-link"
          onSubmit={(e) => {
            e.preventDefault();
            link.mutate({ method: chosenMethod, subject, userId: chosenUser });
          }}
        >
          <SelectField
            label={t('signInMethods.method')}
            value={chosenMethod}
            onChange={(v) => setMethod(v as Method)}
            options={ready.map((m) => ({
              value: m.method,
              label: t(`signInMethods.${m.method}.title`),
            }))}
          />
          <Field
            label={
              chosenMethod === 'cloudflare-access'
                ? t('signInMethods.email')
                : t('signInMethods.outsideName')
            }
            value={subject}
            required
            maxLength={254}
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
            onChange={(e) => setSubject(e.target.value)}
          />
          <SelectField
            label={t('signInMethods.account')}
            value={chosenUser}
            onChange={setUserId}
            options={(users.data?.items ?? []).map((u) => ({ value: u.id, label: u.username }))}
          />
          <colony-button type="submit" loading={link.isPending || undefined}>
            {t('signInMethods.link')}
          </colony-button>
        </form>
        <ErrorNote error={link.error ?? unlink.error ?? users.error} />
      </div>
    </colony-card>
  );
}

function Check(props: {
  label: string;
  hint?: ReactNode;
  checked: boolean;
  onChange: (v: boolean) => void;
}) {
  return (
    <label className="check">
      <input
        type="checkbox"
        checked={props.checked}
        onChange={(e) => props.onChange(e.target.checked)}
      />
      <span>
        <strong>{props.label}</strong>
        {props.hint ? (
          <>
            <br />
            <span className="colony-muted">{props.hint}</span>
          </>
        ) : null}
      </span>
    </label>
  );
}

function PemField(props: {
  label: string;
  hint: string;
  value: string;
  onChange: (v: string) => void;
}) {
  const id = useId();
  return (
    <div className="colony-field">
      <label htmlFor={id}>{props.label}</label>
      <textarea
        id={id}
        className="colony-input mono"
        rows={4}
        value={props.value}
        placeholder="-----BEGIN CERTIFICATE-----"
        spellCheck={false}
        aria-describedby={`${id}-d`}
        onChange={(e) => props.onChange(e.target.value)}
      />
      <span id={`${id}-d`} className="colony-hint">
        {props.hint}
      </span>
    </div>
  );
}
