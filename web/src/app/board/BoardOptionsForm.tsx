import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { MAX_COLUMNS, MIN_COLUMNS } from '@colony/sdk/board';
import type { BoardDoc } from '../api.js';
import { useMe } from '../auth.js';
import { Field, SelectField } from '../components/Field.js';
import { IconField } from '../icons/IconPicker.js';

type Body = Record<string, unknown>;

/**
 * Board settings → General, below name and icon: how the board shows (tab title, favicon,
 * columns, header, clock) and, for admins, whether it's public as a kiosk.
 */
export function BoardOptionsForm({
  board,
  saving,
  onSave,
}: {
  board: BoardDoc;
  saving: boolean;
  onSave: (body: Body) => void;
}) {
  const { t } = useTranslation();
  const isAdmin = useMe().data?.user.role === 'admin';
  const o = board.options;
  const [title, setTitle] = useState(o.title ?? '');
  const [copied, setCopied] = useState(false);
  // Toggles answer at once; the server's copy follows.
  const [flags, setFlags] = useState({
    header: o.header !== false,
    clock: Boolean(o.clock),
    public: board.public,
  });
  const save = (options: Body) => onSave({ options });
  const toggle = (key: keyof typeof flags, value: boolean) => {
    setFlags((f) => ({ ...f, [key]: value }));
    if (key === 'public') onSave({ public: value });
    else save({ [key]: value });
  };
  const kioskUrl = `${location.origin}/k/${board.slug}`;
  const columns = Array.from({ length: MAX_COLUMNS - MIN_COLUMNS + 1 }, (_, i) => MIN_COLUMNS + i);

  return (
    <div className="colony-stack board-options">
      <h3 className="board-options-heading">{t('board.display.title')}</h3>
      <form
        className="colony-row board-options-title"
        onSubmit={(e) => {
          e.preventDefault();
          save({ title: title.trim() || null });
        }}
      >
        <Field
          label={t('board.display.tabTitle')}
          hint={t('board.display.tabTitleHint')}
          value={title}
          maxLength={100}
          placeholder={board.name}
          onChange={(e) => setTitle(e.target.value)}
        />
        <colony-button type="submit" size="sm" loading={saving || undefined}>
          {t('common.save')}
        </colony-button>
      </form>
      <IconField
        label={t('board.display.favicon')}
        value={o.favicon ?? null}
        onChange={(favicon) => save({ favicon })}
      />
      <SelectField
        label={t('board.display.columns')}
        hint={t('board.display.columnsHint')}
        value={String(o.columns ?? 12)}
        onChange={(v) => save({ columns: Number(v) })}
        options={columns.map((n) => ({ value: String(n), label: String(n) }))}
      />
      <label className="check">
        <input
          type="checkbox"
          checked={flags.header}
          onChange={(e) => toggle('header', e.target.checked)}
        />
        <span>{t('board.display.header')}</span>
      </label>
      <label className="check">
        <input
          type="checkbox"
          checked={flags.clock}
          onChange={(e) => toggle('clock', e.target.checked)}
        />
        <span>{t('board.display.clock')}</span>
      </label>

      {isAdmin ? (
        <>
          <h3 className="board-options-heading">{t('board.kiosk.title')}</h3>
          <label className="check">
            <input
              type="checkbox"
              checked={flags.public}
              onChange={(e) => toggle('public', e.target.checked)}
            />
            <span>
              <strong>{t('board.kiosk.public')}</strong>
              <br />
              <span className="colony-muted">{t('board.kiosk.publicHint')}</span>
            </span>
          </label>
          {flags.public ? (
            <div className="colony-row kiosk-link">
              <code>{kioskUrl}</code>
              <colony-button
                size="sm"
                variant="ghost"
                onClick={() =>
                  void navigator.clipboard?.writeText(kioskUrl).then(() => setCopied(true))
                }
              >
                <colony-icon name={copied ? 'check' : 'copy'} size={14}></colony-icon>{' '}
                {copied ? t('board.kiosk.copied') : t('board.kiosk.copy')}
              </colony-button>
              <a href={kioskUrl} target="_blank" rel="noopener" className="link-button">
                {t('board.kiosk.open')}
              </a>
            </div>
          ) : null}
        </>
      ) : null}
    </div>
  );
}
