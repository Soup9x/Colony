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

type SelectProps = {
  label: string;
  value: string;
  onChange: (v: string) => void;
  options: { value: string; label: string }[];
  hint?: ReactNode;
};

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
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
      {hint ? <span className="colony-hint">{hint}</span> : null}
    </div>
  );
}
