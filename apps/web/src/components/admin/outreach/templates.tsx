import { useState } from 'react';
import { Bell, Plus, Trash2 } from 'lucide-react';
import type { Copy, OutreachConfig } from '@/api-client/outreach';
import { uiLocales } from '@/lib/i18n/config';
import { useAdminLanguage } from '../admin-language';
import { Text } from './fields';

type PrimerCopy = OutreachConfig['primer']['templates'][string];
export function Templates<T extends Copy | PrimerCopy>({
  data,
  onChange,
  primer = false,
}: {
  data: Record<string, T>;
  onChange: (next: Record<string, T>) => void;
  primer?: boolean;
}) {
  const t = useAdminLanguage();
  const [chosen, setChosen] = useState('');
  const languages = Object.keys(data);
  const active = Object.hasOwn(data, chosen) ? chosen : languages[0];
  const value = data[active];
  const patch = (changes: Partial<Copy & PrimerCopy>) =>
    onChange({ ...data, [active]: { ...value, ...changes } });
  const name = (lang: string) => uiLocales.find(([code]) => code === lang)?.[1] ?? lang;
  const options = uiLocales.filter(([code]) => !languages.includes(code));
  return (
    <>
      <div className="admin-actions">
        {languages.map((lang) => (
          <button
            key={lang}
            className={'admin-button ' + (active === lang ? 'admin-primary' : '')}
            onClick={() => setChosen(lang)}
          >
            {name(lang)}
          </button>
        ))}
        {options.length > 0 && (
          <label className="admin-button out-add-lang">
            <Plus size={14} />
            {t('添加语言', 'Add language')}
            <select
              value=""
              aria-label={t('添加语言', 'Add language')}
              onChange={(e) => {
                const locale = e.target.value;
                if (!locale) return;
                const template = primer
                  ? { title: '', body: '', accept: '', dismiss: '' }
                  : { title: '', body: '' };
                onChange({ ...data, [locale]: template as T });
                setChosen(locale);
              }}
            >
              <option value="">{t('选择语言', 'Select language')}</option>
              {options.map(([lang, name]) => (
                <option key={lang} value={lang}>
                  {name}
                </option>
              ))}
            </select>
          </label>
        )}
        {languages.length > 1 && active !== 'en' && (
          <button
            className="admin-button admin-ghost admin-danger"
            onClick={() => {
              if (!confirm(t('删除这份文案？', 'Remove this translation?') + ' ' + name(active)))
                return;
              const updated = { ...data };
              delete updated[active];
              onChange(updated);
            }}
          >
            <Trash2 size={14} />
            {t('移除', 'Remove')}
          </button>
        )}
      </div>
      {value && (
        <>
          <div className="out-templates">
            <div className="grid min-w-0 gap-3">
              <Text
                title={t('标题', 'Title')}
                value={value.title}
                onChange={(title) => patch({ title })}
              />
              <Text
                rows={3}
                title={t('正文', 'Body')}
                value={value.body}
                onChange={(body) => patch({ body })}
              />
              {primer ? (
                <div className="out-grid">
                  <Text
                    title={t('允许按钮', 'Accept button')}
                    value={(value as PrimerCopy).accept ?? ''}
                    onChange={(accept) => patch({ accept })}
                  />
                  <Text
                    title={t('稍后按钮', 'Dismiss button')}
                    value={(value as PrimerCopy).dismiss ?? ''}
                    onChange={(dismiss) => patch({ dismiss })}
                  />
                </div>
              ) : (
                <Text
                  title={t('行动按钮', 'Action button')}
                  value={(value as Copy).ctaLabel ?? ''}
                  onChange={(ctaLabel) => patch({ ctaLabel })}
                />
              )}
            </div>
            <div className="out-preview">
              <p className="admin-subtle mb-2">
                {t('预览', 'Preview')} · {name(active)}
              </p>
              <div dir="auto" lang={active}>
                <header className="admin-actions">
                  <Bell size={14} /> ByPage
                </header>
                <strong>{value.title}</strong>
                <p className="whitespace-pre-wrap">{value.body}</p>
                <footer className="flex justify-end gap-4">
                  {primer ? (
                    <>
                      <span>{(value as PrimerCopy).dismiss}</span>
                      <b>{(value as PrimerCopy).accept}</b>
                    </>
                  ) : (
                    <b>{(value as Copy).ctaLabel}</b>
                  )}
                </footer>
              </div>
            </div>
          </div>
          {!primer && (
            <details className="out-disclosure">
              <summary>{t('单独设置邮件文案', 'Customize email copy')}</summary>
              <div className="mt-3 grid gap-3">
                <Text
                  title={t('邮件主题', 'Email subject')}
                  value={(value as Copy).emailSubject ?? ''}
                  placeholder={value.title}
                  onChange={(emailSubject) => patch({ emailSubject })}
                />
                <Text
                  rows={4}
                  title={t('邮件正文', 'Email body')}
                  value={(value as Copy).emailBody ?? ''}
                  placeholder={value.body}
                  onChange={(emailBody) => patch({ emailBody })}
                />
              </div>
            </details>
          )}
        </>
      )}
    </>
  );
}
