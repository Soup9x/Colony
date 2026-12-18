import { useState } from 'react';
import { useTranslation } from 'react-i18next';

/** Copies text; falls back to a hidden textarea on plain-HTTP LAN origins without clipboard API. */
export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.cssText = 'position:fixed;opacity:0';
    document.body.append(ta);
    ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    return ok;
  }
}

export function CopyButton({ text, size = 'sm' }: { text: string; size?: 'sm' | 'md' }) {
  const { t } = useTranslation();
  const [done, setDone] = useState(false);
  return (
    <colony-button
      size={size}
      onClick={async () => {
        setDone(await copyText(text));
        setTimeout(() => setDone(false), 1500);
      }}
    >
      <colony-icon name={done ? 'check' : 'copy'} size={14}></colony-icon>
      {done ? t('common.copied') : t('common.copy')}
    </colony-button>
  );
}

export function downloadText(filename: string, text: string) {
  const url = URL.createObjectURL(new Blob([text], { type: 'text/plain' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
