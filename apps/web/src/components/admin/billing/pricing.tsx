import {
  MAX_SECONDS,
  billingUnits,
  validActionRate,
  needsExchangeRate,
  validModelRates,
} from '@/lib/billing-constraints';
import {
  billingEnabled,
  mobileAIActions,
  type AdminConfig,
  type BillingAction,
  type BillingConfig,
  type ModelPrice,
  type Platform,
} from '@/api-client/billing';
import { useAdminLanguage } from '../admin-language';
import {
  Check,
  ChannelStatus,
  Field,
  Multi,
  Num,
  Rows,
  Section,
  Select,
  Localized,
  List,
  caption,
  emptyCopy,
  fields,
  options,
  platforms,
  type Editor,
  type Choice,
} from './controls';

export function Settings({
  value,
  change,
  payments,
  vertexProject,
}: Editor<BillingConfig> & Pick<AdminConfig, 'payments' | 'vertexProject'>) {
  const t = useAdminLanguage();
  const field = fields(value, change);
  const mobile = fields(value.mobileAI, field('mobileAI').change);
  const standard = t('平台默认模型', 'Platform default');
  function togglePlatform(platform: Platform, enabled: boolean) {
    const nextPlatforms = {
      ios: billingEnabled(value, 'ios'),
      android: billingEnabled(value, 'android'),
      web: billingEnabled(value, 'web'),
      [platform]: enabled,
    };
    change({
      ...value,
      platforms: nextPlatforms,
      enabled: nextPlatforms.ios || nextPlatforms.android || nextPlatforms.web,
    });
  }
  return (
    <>
      <Section
        title={t('各平台计费开关', 'Platform billing switches')}
        hint={t(
          '开关在发布后生效，可按平台独立开启或关闭。关闭的平台会隐藏钱包入口与付费墙，并不再扣除积分。启用前请核对对应渠道的支付凭据、商品映射与沙盒名单。',
          'Changes take effect on publication and apply independently per platform. Disabled platforms hide the wallet and paywalls and stop charging credits. Check credentials, mappings and sandbox access before enabling.',
        )}
      >
        <div className="b-grid">
          {platforms.map(([platform, name]) => (
            <Check
              key={platform}
              label={t(`启用 ${name} 计费`, `Enable ${name} billing`)}
              value={billingEnabled(value, platform)}
              change={(checked) => togglePlatform(platform, checked)}
            />
          ))}
        </div>
        <div className="b-grid">
          <Field
            label={t('默认币种', 'Default currency')}
            {...field('currency')}
            placeholder="USD"
          />
          <Check
            label={t('全员允许沙盒交易', 'Allow sandbox payments for all users')}
            {...field('sandbox')}
          />
        </div>
        <List
          label={t('单独允许沙盒交易的用户 ID', 'Allowed sandbox user IDs')}
          {...field('sandboxAccounts')}
        />
        <p className="admin-note">
          {t(
            '默认关闭全员沙盒。请仅填写允许沙盒交易的用户 ID，勿填写邮箱。渠道凭据由服务端管理。',
            'For restricted access, turn off global sandbox and enter user IDs only. Payment credentials are managed on the server.',
          )}
        </p>
      </Section>
      <Section
        title={t('移动端 AI 模型与免费使用', 'Mobile AI models & free access')}
        hint={t(
          '仅适用于已登录的原生 App 用户，覆盖阅读问答、选文解释、关键词检索、翻译和故事续写。免费时固定使用 GCP DeepSeek，每次按 0 积分记账，无需会员且不消耗免费次数或会员额度。Web、访客和其他付费项目不受影响。',
          'Applies to signed-in app users for reading Q&A, explanations, search terms, translation and story continuations. Free access uses GCP DeepSeek and records each use at 0 credits. It requires no membership and uses no free or member quotas. Web, guests and other paid features are unaffected.',
        )}
      >
        <div className="b-pair">
          {platforms.map(([platform, name]) => {
            if (platform === 'web') return null;
            const policy = value.mobileAI[platform];
            const edit = fields(policy, mobile(platform).change);
            const regular = policy.model === 'default' ? standard : 'GCP DeepSeek';
            return (
              <div key={platform} className="b-box b-stack">
                <Select
                  label={t(`${name} 模型`, `${name} model`)}
                  choices={[
                    ['default', standard],
                    ['gcp-deepseek', 'GCP DeepSeek'],
                  ]}
                  disabled={policy.free}
                  value={policy.free ? 'gcp-deepseek' : policy.model}
                  change={edit('model').change}
                />
                <Check
                  label={t(`${name} 用户免费使用 AI`, `Free AI for ${name} users`)}
                  {...edit('free')}
                />
                {policy.free && (
                  <p className="admin-note">
                    {t(
                      `关闭免费后使用${regular}。`,
                      `Turning off free access restores ${regular}.`,
                    )}
                  </p>
                )}
              </div>
            );
          })}
        </div>
        {vertexProject ? (
          <p className="admin-note">
            {t('Vertex AI 项目', 'Vertex AI project')} · {vertexProject} ·{' '}
            {t('尚未验证访问权限', 'Access has not been verified')}
          </p>
        ) : (
          <p className="admin-warning">
            {t(
              '启用 GCP DeepSeek 或免费 AI 前，请在服务端配置 VERTEX_AI_PROJECT_ID。',
              'Set VERTEX_AI_PROJECT_ID on the server before enabling GCP DeepSeek or free AI.',
            )}
          </p>
        )}
      </Section>
      <ChannelStatus config={value} payments={payments} />
      <Section
        title={t('新用户与访客', 'New users & guests')}
        hint={t(
          '访客限额用于免费访客推进剧情。每分钟上限由所有访客共享，每日上限按 UTC 计算。赠送为 0 表示不赠送，限额为 0 表示不限。',
          'These limits apply to free guest turns. The per-minute cap is global and days use UTC. Zero grants no welcome credits or removes a rate limit.',
        )}
      >
        <div className="b-grid">
          <Num label={t('注册赠送积分', 'Welcome credits')} {...field('welcome')} />
          <Num label={t('访客赠送积分', 'Guest credits')} {...field('guestWelcome')} />
          <Num label={t('访客每日上限', 'Daily guest cap')} {...field('guestDaily')} />
          <Num label={t('访客每分钟上限', 'Guest cap per minute')} {...field('guestPerMinute')} />
          <Num
            label={t('同 IP 访客每日上限', 'Daily guest cap per IP')}
            {...field('guestDailyPerIp')}
          />
        </div>
      </Section>
      <Section title={t('首购条件', 'First purchase')}>
        <Num
          label={t('首购有效期（秒）', 'First purchase window in seconds')}
          max={MAX_SECONDS}
          {...field('firstPurchaseSeconds')}
        />
        <Multi
          label={t('相关计费项目', 'Relevant actions')}
          hint={t(
            '首次出现余额不足时启动倒计时，不勾选表示不限项目。',
            'Leave empty for all actions.',
          )}
          choices={options(value.actions, t)}
          {...field('firstPurchaseActions')}
        />
      </Section>
    </>
  );
}

const blankAction = (): BillingAction => ({
  id: '',
  name: emptyCopy(),
  unit: 'request',
  price: 0,
  per: 1,
  enabled: false,
  memberOnly: false,
  guest: false,
  freeCount: 0,
});
export function Actions({ value, change }: Editor<BillingConfig>) {
  const t = useAdminLanguage();
  const field = fields(value, change);
  const units: Choice<BillingAction['unit']>[] = [
    ['request', t('请求', 'Request')],
    ['character', t('字符', 'Character')],
    ['token', 'Token'],
    ['image', t('图片', 'Image')],
    ['second', t('秒', 'Second')],
  ];
  return (
    <Rows
      title={t('计费项目', 'Billing actions')}
      hint={t(
        '内置项目请保留 ID。停用计费时仍检查访问权限。免费次数是每个用户的一次性额度。按 Token 计费时，模型售价优先。',
        'Keep built-in IDs. Access checks apply even with charging off. Free uses are granted once per user. Model rates take priority for token billing.',
      )}
      {...field('actions')}
      blank={blankAction}
      duplicate={(item) => {
        const copy: BillingAction = { ...item, id: '', enabled: false, unit: 'request' };
        delete copy.reserveCredits;
        return copy;
      }}
      identify={(v) => ({ id: v.id, name: caption(v.name, t), enabled: v.enabled })}
      render={(item, set) => {
        const edit = fields(item, set);
        const allowed = billingUnits(item.id);
        return (
          <>
            <p className="admin-note">
              {mobileAIActions.includes(item.id)
                ? t('已接入业务调用', 'Integrated action')
                : t(
                    '扩展项目，仅在业务接入该 ID 后生效。',
                    'Extension. Takes effect when the app calls this ID.',
                  )}
            </p>
            <Field
              label={t('计费项目 ID', 'Action ID')}
              mono
              value={item.id}
              change={(id) => {
                const next = { ...item, id };
                if (!billingUnits(id).includes(item.unit)) {
                  next.unit = 'request';
                  delete next.reserveCredits;
                }
                set(next);
              }}
            />
            <Localized label={t('名称', 'Name')} {...edit('name')} />
            <div className="b-grid">
              <Check label={t('启用计费', 'Charge for use')} {...edit('enabled')} />
              <Check
                label={t('仅会员可用', 'Members only')}
                value={item.memberOnly}
                change={(memberOnly) =>
                  set({ ...item, memberOnly, guest: memberOnly ? false : item.guest })
                }
              />
              <Check
                label={t('访客可用', 'Allow guests')}
                value={item.guest}
                change={(guest) =>
                  set({ ...item, guest, memberOnly: guest ? false : item.memberOnly })
                }
              />
              <Select<BillingAction['unit']>
                label={t('计量单位', 'Unit')}
                choices={units.filter(([unit]) => allowed.includes(unit))}
                value={item.unit}
                change={(unit) => {
                  const next = { ...item, unit };
                  if (unit === 'token') next.reserveCredits ??= 0;
                  else delete next.reserveCredits;
                  set(next);
                }}
              />
              <Num label={t('每份单位数', 'Units per charge')} min={1} {...edit('per')} />
              <Num label={t('每份积分', 'Credits per charge')} {...edit('price')} />
              <Num label={t('每人免费次数', 'Free uses per user')} {...edit('freeCount')} />
            </div>
            {item.unit === 'token' && (
              <Num
                label={t('单次预扣和实收积分上限', 'Maximum credits reserved and charged per call')}
                min={item.enabled ? 1 : 0}
                hint={t(
                  '启用后须填正整数。免费请求不预扣。收费请求须有足够余额，按实际 Token 用量结算，退回多余预扣，不限制模型输出。',
                  'Enter a positive integer when enabled. Free requests skip reservation. Paid requests require sufficient balance. Unused credits are returned. This does not limit output.',
                )}
                value={item.reserveCredits ?? 0}
                change={edit('reserveCredits').change}
              />
            )}
            {!validActionRate(item) && (
              <p className="admin-danger">
                {t(
                  '费率超出结算精度，请降低单价或增大每份单位数。',
                  'Rate exceeds settlement precision. Lower the price or raise units per charge.',
                )}
              </p>
            )}
            <p className="admin-inset">
              {item.per} {units.find(([id]) => id === item.unit)?.[1]} → {item.price}{' '}
              {t('积分', 'credits')}
              {item.unit === 'request' && item.per > 1 && (
                <>
                  {' · '}
                  {t('逐次向上取整，每次请求扣', 'Rounded up per request')}{' '}
                  {Math.ceil(item.price / item.per)} {t('积分', 'credits')}
                </>
              )}
            </p>
          </>
        );
      }}
    />
  );
}
const blankModel = (): ModelPrice => ({
  model: '',
  inputCost: 0,
  outputCost: 0,
  cacheCost: 0,
  inputPrice: 0,
  outputPrice: 0,
  cachePrice: 0,
  creditsPerUsd: 1,
});

export function Models({ value, change }: Editor<BillingConfig>) {
  const t = useAdminLanguage();
  const edit = fields(value.deepseek, fields(value, change)('deepseek').change);
  return (
    <>
      <Section
        title="GCP DeepSeek · Vertex AI"
        hint={t(
          '在「基础设置」按平台选择模型。上下文窗口和最大输出仅描述模型能力，不会给请求设置长度上限。请在下方使用相同的模型 ID 维护成本与售价。',
          'Select the model per platform in Settings. Context window and maximum output describe model capabilities and do not set request limits. Use the same model ID below to set costs and selling prices.',
        )}
      >
        <div className="b-pair">
          <Field label={t('模型 ID', 'Model ID')} mono required {...edit('model')} />
          <Select
            label={t('推理强度', 'Reasoning effort')}
            choices={[
              ['none', t('关闭', 'None')],
              ['low', t('低', 'Low')],
              ['medium', t('中', 'Medium')],
              ['high', t('高', 'High')],
            ]}
            {...edit('reasoningEffort')}
          />
          <Num
            label={t('上下文窗口（Token）', 'Context window (tokens)')}
            min={1}
            max={Number.MAX_SAFE_INTEGER}
            {...edit('contextWindow')}
          />
          <Num
            label={t('最大输出（Token）', 'Maximum output (tokens)')}
            min={1}
            max={Number.MAX_SAFE_INTEGER}
            {...edit('maxTokens')}
          />
        </div>
        {!value.models.some((rate) => rate.model === value.deepseek.model) && (
          <p className="admin-warning">
            {t(
              '未配置模型费率，无法核算成本。按 Token 收费时将使用计费项目的单价。',
              'Model costs are unavailable until rates are configured. Token charges use the action rate.',
            )}
          </p>
        )}
      </Section>
      <ModelRates value={value} change={change} />
    </>
  );
}

function ModelRates({ value, change }: Editor<BillingConfig>) {
  const t = useAdminLanguage();
  const field = fields(value, change);
  const rates = [
    [t('输入', 'Input'), 'inputCost', 'inputPrice'],
    [t('缓存命中', 'Cached input'), 'cacheCost', 'cachePrice'],
    [t('输出', 'Output'), 'outputCost', 'outputPrice'],
  ] as const;
  return (
    <Rows
      title={t('模型定价', 'Model rates')}
      hint={t(
        '所有费率均为每百万 Token 的美元价。成本供核算，实际扣费由售价和积分兑换率决定。请使用服务端调用的模型标识。',
        'All rates are USD per million tokens. Costs are for accounting. Selling prices and credits per USD determine charges. Enter the model ID used on the server.',
      )}
      {...field('models')}
      blank={blankModel}
      duplicate={(m) => ({ ...m, model: '' })}
      identify={(m) => ({
        name: m.model,
        id: m.model ? m.creditsPerUsd + ' ' + t('积分 / 美元', 'credits / USD') : '',
      })}
      render={(item, set) => {
        const edit = fields(item, set);
        return (
          <>
            <div className="b-pair">
              <Field label={t('模型 ID', 'Model ID')} mono {...edit('model')} />
              <Num
                label={t('每美元兑换积分', 'Credits per USD')}
                {...edit('creditsPerUsd')}
                decimal
              />
            </div>
            {needsExchangeRate(item) && !item.creditsPerUsd ? (
              <p className="admin-danger">
                {t(
                  '存在非零售价，每美元兑换积分必须大于 0。',
                  'Enter a positive conversion rate when any price is nonzero.',
                )}
              </p>
            ) : (
              !validModelRates(item) && (
                <p className="admin-danger">
                  {t(
                    '每百万 Token 折算积分超出可计费范围。',
                    'Converted rate per million tokens is out of range.',
                  )}
                </p>
              )
            )}
            {rates.map(([name, cost, price]) => (
              <div className="b-box b-stack" key={cost}>
                <h3>{name}</h3>
                <div className="b-grid">
                  <Num label={t('成本（美元）', 'Cost (USD)')} {...edit(cost)} decimal />
                  <Num label={t('售价（美元）', 'Price (USD)')} {...edit(price)} decimal />
                  <div className="admin-inset">
                    <span className="admin-subtle">
                      {t('每百万 Token 积分', 'Credits per 1M tokens')}
                    </span>
                    <div>
                      {(item[price] * item.creditsPerUsd).toLocaleString(t('zh-CN', 'en-US'), {
                        maximumFractionDigits: 8,
                      })}
                    </div>
                  </div>
                </div>
                {item[price] < item[cost] && (
                  <p className="admin-warning">{t('当前售价低于成本。', 'Selling below cost.')}</p>
                )}
              </div>
            ))}
          </>
        );
      }}
    />
  );
}
