import { useTranslation } from 'react-i18next';

type Choice = 'empty' | 'sample';

export function BoardStep({
  value,
  onChange,
  onBack,
  onNext,
}: {
  value: Choice;
  onChange: (v: Choice) => void;
  onBack: () => void;
  onNext: () => void;
}) {
  const { t } = useTranslation();
  const option = (v: Choice, preview: React.ReactNode) => (
    <label className={`choice ${value === v ? 'selected' : ''}`}>
      <input
        type="radio"
        name="board"
        value={v}
        checked={value === v}
        onChange={() => onChange(v)}
      />
      <div className="choice-preview" aria-hidden="true">
        {preview}
      </div>
      <strong>{t(`setup.board.${v}`)}</strong>
      <span className="colony-muted">{t(`setup.board.${v}Hint`)}</span>
    </label>
  );
  return (
    <div className="colony-stack">
      <div>
        <h1>{t('setup.board.title')}</h1>
        <p className="colony-muted">{t('setup.board.intro')}</p>
      </div>
      <div className="choices">
        {option(
          'sample',
          <div className="mini-board">
            {Array.from({ length: 7 }, (_, i) => (
              <span key={i} className={`m${i}`} />
            ))}
          </div>,
        )}
        {option(
          'empty',
          <div className="mini-board empty">
            <colony-icon name="plus" size={20}></colony-icon>
          </div>,
        )}
      </div>
      <div className="wizard-actions">
        <colony-button variant="ghost" onClick={onBack}>
          {t('common.back')}
        </colony-button>
        <colony-button variant="primary" onClick={onNext}>
          {t('common.continue')}
        </colony-button>
      </div>
    </div>
  );
}
