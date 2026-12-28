import { useId, type InputHTMLAttributes, type ReactNode } from 'react';

type Props = InputHTMLAttributes<HTMLInputElement> & {
  label: string;
  hint?: ReactNode;
  error?: string | null;
};

/** Labelled input with hint and inline error, using design-system classes. */
export function Field({ label, hint, error, className, ...input }: Props) {
  const id = useId();
  return (
    <div className="colony-field">
      <label htmlFor={id}>{label}</label>
      <input
        id={id}
        className={`colony-input ${className ?? ''}`}
        aria-invalid={error ? true : undefined}
        aria-describedby={error || hint ? `${id}-d` : undefined}
        {...input}
      />
      {error ? (
        <span id={`${id}-d`} className="colony-error">
          {error}
        </span>
      ) : hint ? (
        <span id={`${id}-d`} className="colony-hint">
          {hint}
        </span>
      ) : null}
    </div>
  );
}

export type SelectOption = { value: string; label: string; group?: string };

type SelectProps = {
  label: string;
  value: string;
  onChange: (v: string) => void;
  /** Options with the same `group` (next to each other) go under its heading. */
  options: SelectOption[];
  hint?: ReactNode;
};

const optionOf = (o: SelectOption) => (
  <option key={o.value} value={o.value}>
    {o.label}
  </option>
);
function grouped(options: SelectOption[]): [string | undefined, SelectOption[]][] {
  const out: [string | undefined, SelectOption[]][] = [];
  for (const o of options) {
    const last = out.at(-1);
    if (last && last[0] === o.group) last[1].push(o);
    else out.push([o.group, [o]]);
  }
  return out;
}

export function SelectField({ label, value, onChange, options, hint }: SelectProps) {
  const id = useId();
  return (
    <div className="colony-field">
      <label htmlFor={id}>{label}</label>
      <select
        id={id}
        className="colony-select"
        value={value}
        onChange={(e) => onChange(e.target.value)}
      >
        {grouped(options).map(([group, list]) =>
          group === undefined ? (
            list.map(optionOf)
          ) : (
            <optgroup key={`group ${group}`} label={group}>
              {list.map(optionOf)}
            </optgroup>
          ),
        )}
      </select>
      {hint ? <span className="colony-hint">{hint}</span> : null}
    </div>
  );
}
