/**
 * opencli 浏览器 profile 解析。
 *
 * 为什么不写死 profile id：
 *   opencli 的 contextId 是「本机 Chrome 扩展连接时生成的标识」，
 *   换一台电脑就是另一个值。把它写死会导致 bridge.connect 把它当成
 *   硬性要求，daemon 会一直等一个永远不存在的 profile，表现为无限挂起。
 *
 * 策略：
 *   - 用户显式指定（参数或 SAU_OPENCLI_PROFILE）时，按显式值走；
 *   - 未指定时返回 undefined，交给 opencli 自己仲裁：
 *     它读 ~/.opencli/browser-profiles.json 的 defaultContextId，
 *     并且只作为「偏好」而非硬性要求，会对着真实连接做匹配。
 *     只有一个 Chrome 连着时会自动选中，多开时才要求用户选择。
 */

/** 返回可用于 bridge.connect 的 contextId；undefined 表示交给 opencli 仲裁。 */
export function resolveContextId(explicit) {
  const raw = String(explicit ?? '').trim()
    || String(process.env.SAU_OPENCLI_PROFILE ?? '').trim();
  return raw || undefined;
}