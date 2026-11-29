/**
 * 产品身份的唯一来源。
 *
 * 这个插件是从「豆包工作」的社区实现改造来的（MIT，见 README），改造时最容易
 * 漏的就是产品名：登录页地址、诊断目录、保管库目录、面向用户的报错，原先散落
 * 在十几个文件里，各写一遍「豆包」。后果是 Dola 的用户被提示去登录 doubao.com。
 *
 * 现在这些身份只在这里定义一次，别处一律 import，不再出现硬编码的产品名。
 * 需要区分「上游」与「本产品」时：本产品用 BRAND.name / BRAND.short，
 * 讲错误码、风控这类上游行为时用「上游」，不要写成某个具体品牌。
 */
export const BRAND = Object.freeze({
  /** 面向用户的产品名 */
  name: 'Dola Work',
  /** 句子中间的短名 */
  short: 'Dola',
  /** 网页入口 */
  web: 'https://www.dola.com',
  /** 网页对话页（风控要人去发一句话时就指这里） */
  chatUrl: 'https://www.dola.com/chat/',
  /** 本插件自己的配置目录名（保管库、诊断都在它下面） */
  vaultDir: 'magpie-dola-work-auth',
  /** 覆盖保管库路径的环境变量 */
  vaultEnv: 'DOLA_WORK_VAULT',
  /**
   * 改造前的共享目录。两个插件（豆包工作、Dola Work）曾经把凭据写进同一个
   * 目录、共用同一把 key，会互相看见、互相覆盖。现在只从这里把「明确属于本插件」
   * 的账号迁移一次（先写新目录、再删旧目录那份），豆包的账号与旧 key 原样保留。
   */
  legacyVaultDir: 'magpie-doubao-work-auth',
  legacyVaultEnv: 'DOUBAO_WORK_VAULT',
})

export const PRODUCT = BRAND.name
export const SHORT = BRAND.short
export const WEB = BRAND.web
export const CHAT_URL = BRAND.chatUrl
