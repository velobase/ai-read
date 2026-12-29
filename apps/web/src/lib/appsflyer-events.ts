export const campaignKey = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;
export const attPromptTriggers = ['first_open', 'after_first_turn'] as const;
export type AttPromptTrigger = (typeof attPromptTriggers)[number];

export const appsFlyerEvents = [
  { name: 'af_content_view', zh: '查看故事', en: 'View story' },
  { name: 'story_start', zh: '开始故事', en: 'Start story' },
  { name: 'first_interaction', zh: '首次完成故事续写', en: 'First story continuation' },
  { name: 'paywall_view', zh: '展示付费页', en: 'View paywall' },
  { name: 'af_initiated_checkout', zh: '发起结账', en: 'Start checkout' },
  { name: 'af_complete_registration', zh: '完成注册', en: 'Complete registration' },
  { name: 'UserActivated', zh: '达到故事续写轮数', en: 'Reach activation threshold' },
  { name: 'af_spent_credits', zh: '消费积分', en: 'Spend credits' },
  { name: 'af_purchase', zh: '购买成功', en: 'Purchase' },
  { name: 'af_subscribe', zh: '首次订阅', en: 'New subscription' },
  { name: 'subscription_renewal', zh: '订阅续费', en: 'Renew subscription' },
  { name: 'af_refund', zh: '退款', en: 'Refund' },
] as const;
