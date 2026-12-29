import { useRef, useState } from 'react';
import { Search } from 'lucide-react';
import type { AdminWallet, BillingConfig } from '@/api-client/billing';
import { useAdminLanguage } from '../admin-language';
import { Dialog, Field, List, Num, Section, Select, caption, time } from './controls';
import { errorText, useAdminRequest, type Adjustment } from './admin-api';

function Operations({
  user,
  config,
  done,
}: {
  user: AdminWallet;
  config: BillingConfig;
  done: (user: AdminWallet) => void;
}) {
  const t = useAdminLanguage();
  const request = useAdminRequest();
  const [op, setOp] = useState<Adjustment['op']>('adjust');
  const [delta, setDelta] = useState('');
  const [sku, setSku] = useState('');
  const [days, setDays] = useState(30);
  const [credits, setCredits] = useState('');
  const [tags, setTags] = useState(user.tags);
  const [reason, setReason] = useState('');
  const [notice, setNotice] = useState('');
  const [review, setReview] = useState<Adjustment>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const retry = useRef<{ key: string; signature: string } | null>(null);
  const plans = config.products.filter((item) => item.kind === 'subscription');
  const selected = plans.find((p) => p.sku === sku);
  const common = { user: user.userId, reason: reason.trim() };
  const proposed: Adjustment =
    op === 'adjust'
      ? { op, ...common, delta: Number(delta) }
      : op === 'tags'
        ? { op, ...common, tags }
        : { op, ...common, sku, days, ...(credits.trim() ? { credits: Number(credits) } : {}) };
  const valid =
    op === 'adjust'
      ? /^[+-]?\d+$/.test(delta.trim()) &&
        Number.isSafeInteger(+delta) &&
        Math.abs(+delta) <= 2147483647 &&
        +delta !== 0 &&
        user.wallet.available + +delta >= 0
      : op === 'grant'
        ? selected &&
          Number.isSafeInteger(days) &&
          days > 0 &&
          days <= 3650 &&
          (!credits.trim() ||
            (/^\d+$/.test(credits.trim()) &&
              Number.isSafeInteger(+credits) &&
              +credits <= 2147483647))
        : JSON.stringify(tags) !== JSON.stringify(user.tags) && new Set(tags).size === tags.length;
  async function confirm() {
    if (!review || busy) return;
    setBusy(true);
    setError('');
    try {
      const signature = JSON.stringify(review);
      if (retry.current?.signature !== signature)
        retry.current = { signature, key: crypto.randomUUID() };
      const response = await request(t, { ...review, key: retry.current.key });
      retry.current = null;
      setReview(undefined);
      setReason('');
      setDelta('');
      setCredits('');
      setSku('');
      setTags(response.tags);
      done(response);
      setNotice(t('操作完成，已更新账目。', 'Done. Account refreshed.'));
    } catch (e) {
      setError(errorText(e, t));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Section
      title={t('账号操作', 'Account actions')}
      hint={t(
        '此处使用已发布的套餐。确认后立即写入用户账户和审计记录。',
        'These actions use published plans. Confirmation immediately updates the account and its audit trail.',
      )}
    >
      <Select
        label={t('操作类型', 'Action')}
        value={op}
        change={(v) => {
          setOp(v);
          setReason('');
        }}
        choices={[
          ['adjust', t('增减积分', 'Adjust credits')],
          ['grant', t('赠送会员', 'Grant membership')],
          ['tags', t('编辑分群标签', 'Edit audience tags')],
        ]}
      />
      {op === 'adjust' && (
        <>
          <Field
            label={t('积分变动（正数增加，负数扣除）', 'Credit change (positive or negative)')}
            value={delta}
            change={setDelta}
            placeholder="+100"
          />
          {delta.trim() && !valid && (
            <p className="admin-warning">
              {t(
                '请输入非零整数，扣除量不能超过可用余额。',
                'Enter a non-zero integer within the available balance.',
              )}
            </p>
          )}
          {valid && (
            <p className="admin-inset">
              {t('预计可用余额', 'Estimated balance')} · {user.wallet.available} →{' '}
              {user.wallet.available + Number(delta)}
            </p>
          )}
        </>
      )}
      {op === 'grant' && (
        <>
          <Select
            label={t('会员套餐', 'Published plan')}
            value={sku}
            change={setSku}
            choices={[
              ['', t('请选择会员套餐', 'Choose a plan')],
              ...plans.map((p) => [p.sku, caption(p.name, t) + ' · ' + p.sku] as const),
            ]}
          />
          <div className="b-pair">
            <Num label={t('有效天数', 'Days')} min={1} max={3650} value={days} change={setDays} />
            <Field
              label={t(
                '随赠积分（留空按套餐，0 不赠）',
                'Credits (blank for plan default, 0 for none)',
              )}
              value={credits}
              change={setCredits}
              placeholder={String(selected?.credits ?? 0)}
            />
          </div>
          {user.member && (
            <p className="admin-warning">
              {t(
                '该账号已有会员，请核对现有套餐和到期时间。',
                'This user already has a membership. Check their plan and expiry.',
              )}
            </p>
          )}
        </>
      )}
      {op === 'tags' && (
        <List
          label={t('账号全部标签（留空清除）', 'Account tags (leave blank to clear)')}
          value={tags}
          change={setTags}
        />
      )}
      <Field
        label={t('操作原因（必填）', 'Reason (required)')}
        multiline
        value={reason}
        change={setReason}
      />
      <div>
        <button
          className="admin-button admin-primary"
          disabled={!valid || !reason.trim()}
          onClick={() => {
            setError('');
            setNotice('');
            setReview(proposed);
          }}
        >
          {t('核对操作', 'Review action')}
        </button>
      </div>
      {notice && (
        <p role="status" className="admin-message">
          {notice}
        </p>
      )}
      {review && (
        <Dialog
          title={t('确认账号操作', 'Confirm account action')}
          busy={busy}
          close={() => setReview(undefined)}
        >
          <div className="admin-inset">
            <b>{user.email}</b>
            <div>{review.user}</div>
            {review.op === 'adjust' ? (
              <p>
                {t('变动积分', 'Credit change')} {review.delta > 0 ? '+' : ''}
                {review.delta} · {user.wallet.available} → {user.wallet.available + review.delta}
              </p>
            ) : review.op === 'tags' ? (
              <p>
                {t('账号标签', 'Tags')} · {user.tags.join(', ') || '—'} →{' '}
                {review.tags.join(', ') || '—'}
              </p>
            ) : (
              <p>
                {t('赠送会员', 'Grant')} · {review.sku} · {review.days} {t('天', 'days')} ·{' '}
                {review.credits ?? selected?.credits} {t('积分', 'credits')}
              </p>
            )}
          </div>
          <p>
            {t('原因', 'Reason')} · {review.reason}
          </p>
          {error && (
            <div className="admin-message whitespace-pre-wrap" role="alert">
              {error}
              <p>{t('重试将使用相同请求编号。', 'Retry uses the same request ID.')}</p>
            </div>
          )}
          <div className="admin-actions justify-end">
            <button className="admin-button" onClick={() => setReview(undefined)}>
              {t('取消', 'Cancel')}
            </button>
            <button className="admin-button admin-primary" onClick={confirm}>
              {t('确认执行', 'Confirm')}
            </button>
          </div>
        </Dialog>
      )}
    </Section>
  );
}

export function Accounts({ config }: { config: BillingConfig }) {
  const t = useAdminLanguage();
  const request = useAdminRequest();
  const [query, setQuery] = useState('');
  const [user, setUser] = useState<AdminWallet>();
  const [busy, setBusy] = useState(false);

  const [error, setError] = useState('');
  const [revision, setRevision] = useState(0);
  async function lookup(more = false) {
    if (busy || (!more && !query.trim())) return;
    setError('');
    setBusy(true);
    if (!more) setUser(undefined);
    try {
      const data = await request(t, {
        op: 'user',
        user: more && user ? user.userId : query.trim(),
        cursor: more ? user?.cursor : undefined,
      });
      if (more && user)
        setUser({ ...user, entries: [...user.entries, ...data.entries], cursor: data.cursor });
      else {
        setUser(data);
        setRevision((v) => v + 1);
      }
    } catch (e) {
      setError(errorText(e, t));
    } finally {
      setBusy(false);
    }
  }
  const member = user?.member;
  return (
    <fieldset className="b-stack" disabled={busy}>
      <Section title={t('用户账务', 'User wallet')}>
        <form
          className="admin-actions"
          onSubmit={(e) => {
            e.preventDefault();
            void lookup();
          }}
        >
          <input
            className="admin-input flex-1"
            value={query}
            aria-label={t('邮箱或用户 ID', 'Email or user ID')}
            autoComplete="off"
            placeholder={t('输入邮箱或完整用户 ID', 'Email or full user ID')}
            onChange={(e) => setQuery(e.target.value)}
          />
          <button type="submit" className="admin-button admin-primary" disabled={!query.trim()}>
            <Search size={14} />
            {t('查询', 'Search')}
          </button>
        </form>
        {error && (
          <div role="alert" className="admin-message whitespace-pre-wrap">
            {error}
          </div>
        )}
      </Section>
      {user && (
        <>
          <Section title={user.email || user.userId} hint={user.userId}>
            <div className="admin-actions">
              {user.tags.map((tag) => (
                <span className="admin-badge" key={tag}>
                  {tag}
                </span>
              ))}
            </div>
            <div className="b-grid">
              {[
                [t('可用积分', 'Available'), user.wallet.available],
                [t('冻结', 'Held'), user.wallet.held],
                [t('永久', 'Permanent'), user.wallet.permanent],
                [t('订阅', 'Subscription'), user.wallet.subscription],
                [t('限时', 'Limited'), user.wallet.limited],
                [t('奖励', 'Reward'), user.wallet.reward],
              ].map(([label, value]) => (
                <div key={label} className="admin-inset">
                  <div className="admin-subtle">{label}</div>
                  <b>{value}</b>
                </div>
              ))}
            </div>
            {user.wallet.expiring.length > 0 && (
              <details>
                <summary>{t('额度到期时间', 'Expiring credits')}</summary>
                {user.wallet.expiring.map((row, i) => (
                  <p key={i}>
                    {time(row.expiresAt, t)} · {row.amount}
                  </p>
                ))}
              </details>
            )}
            {member ? (
              <div className="b-box b-stack">
                <h3>
                  {caption(member.name, t)} · {member.sku} · {member.platform}
                </h3>
                <p>
                  {t('到期', 'Expires')} {time(member.endsAt, t)} ·{' '}
                  {member.renewing ? t('自动续订', 'Renewing') : t('不续订', 'Not renewing')}
                </p>
                {Object.entries(member.remaining).map(([id, n]) => (
                  <p key={id}>
                    {id} · {t('剩余', 'Remaining')} {n}
                  </p>
                ))}
              </div>
            ) : (
              <p className="admin-subtle">{t('当前无会员', 'No current membership')}</p>
            )}
          </Section>
          <Operations key={revision} user={user} config={config} done={setUser} />
          <Section
            title={t('积分流水', 'Ledger')}
            actions={
              user.cursor ? (
                <button className="admin-button" onClick={() => lookup(true)}>
                  {t('加载更早记录', 'Load older entries')}
                </button>
              ) : null
            }
          >
            {user.entries.length ? (
              <div className="b-scroll">
                <table className="b-table">
                  <thead>
                    <tr>
                      <th>{t('时间', 'Time')}</th>
                      <th>{t('类型', 'Type')}</th>
                      <th>{t('项目', 'Action')}</th>
                      <th>{t('积分账户', 'Bucket')}</th>
                      <th>{t('变动', 'Change')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {user.entries.map((e) => (
                      <tr key={e.id}>
                        <td>{time(e.at, t)}</td>
                        <td>{e.kind}</td>
                        <td>{e.action}</td>
                        <td>{e.bucket}</td>
                        <td className={e.amount < 0 ? 'admin-danger' : 'b-added'}>
                          {e.amount > 0 ? '+' : ''}
                          {e.amount}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <p className="admin-note">{t('暂无流水', 'No entries')}</p>
            )}
          </Section>
          <Section title={t('账号操作审计', 'Account audit')}>
            {!user.audit.length && (
              <p className="admin-note">{t('暂无操作记录', 'No account changes')}</p>
            )}
            {user.audit.map((e, i) => (
              <div key={i} className="b-box">
                <b>{e.operation}</b> · {time(e.at, t)} · {e.actor}
                <p>{e.reason}</p>
              </div>
            ))}
          </Section>
        </>
      )}
    </fieldset>
  );
}
