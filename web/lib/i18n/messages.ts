/**
 * UI strings by locale. Expand keys as screens are translated.
 * Chat bots stay English until a separate channel i18n pass.
 *
 * Indonesian has every key (typed, and pinned by test/i18nCoverage.test.js).
 * Korean and Chinese have every key outside the screens they have not been
 * translated for yet (KoZhKey); there t() shows the English.
 */

import type { LocaleCode } from '../locale';
import { payEn, payKo, payZh, payId } from './pay.ts';
import { payerEn, payerId, type PayerKey } from './payer.ts';
import { walletEn, walletId, type WalletKey } from './wallet.ts';
import { homeEn, homeId, type HomeKey } from './home.ts';
import { swapEn, swapId, type SwapKey } from './swap.ts';
import { businessEn, businessId, type BusinessKey } from './business.ts';
import { exploreEn, exploreId, type ExploreKey } from './explore.ts';
import { tradeEn, tradeId, type TradeKey } from './trade.ts';
import { tasksEn, tasksId, type TasksKey } from './tasks.ts';
import { projectsEn, projectsId, type ProjectsKey } from './projects.ts';
import { accountTabsEn, accountTabsId, type AccountTabsKey } from './accountTabs.ts';
import { chromeEn, chromeId, type ChromeKey } from './chrome.ts';
import { titlesEn, titlesId, type TitlesKey } from './titles.ts';

export type MessageKey = keyof typeof en;

/** Keys Korean and Chinese carry. The rest fall back to English for them. */
type KoZhKey = Exclude<MessageKey, PayerKey | WalletKey | HomeKey | SwapKey | BusinessKey | ExploreKey | TradeKey | TasksKey | ProjectsKey | AccountTabsKey | ChromeKey | TitlesKey>;

const en = {
  // Auth
  'auth.signup.kicker': 'Get started',
  'auth.signup.title': 'Create your Flizy account',
  'auth.signup.blurb':
    'After signup the dashboard opens the Flizy bot on WhatsApp or Telegram with your link code filled in.',
  'auth.signup.step1': 'Account, @username, Flizy wallet',
  'auth.signup.step2': 'Set unlock PIN (required for lock/unlock)',
  'auth.signup.step3': 'Link chat + platforms (e.g. GitHub), claim holds',
  'auth.signup.displayName': 'Display name (optional)',
  'auth.signup.displayNameHint':
    'Any language — Korean, Chinese, etc. How we greet you. Not your @username.',
  'auth.signup.displayNamePh': 'How we greet you',
  'auth.signup.username': 'Username (required)',
  'auth.signup.usernamePh': 'letters and numbers only',
  'auth.signup.usernameHint':
    'Your Flizy name in payments (claimed by @you). a–z and 0–9 only. Change once every 30 days. Not used to route money.',
  'auth.signup.email': 'Email',
  'auth.signup.password': 'Password',
  'auth.signup.confirm': 'Retype password',
  'auth.signup.submit': 'Create account',
  'auth.signup.submitting': 'Creating account...',
  'auth.signup.hasAccount': 'Already have an account?',
  'auth.signup.login': 'Log in',
  'auth.signup.language': 'Language',

  'auth.login.kicker': 'Welcome back',
  'auth.login.title': 'Log in',
  'auth.login.blurb': 'Open your dashboard to manage trusted people, WhatsApp and Telegram.',
  'auth.login.email': 'Email',
  'auth.login.password': 'Password',
  'auth.login.submit': 'Sign in',
  'auth.login.submitting': 'Signing in...',
  'auth.login.newHere': 'New here?',
  'auth.login.create': 'Create an account',

  // Nav
  'nav.home': 'Home',
  'nav.wallet': 'Wallet',
  'nav.history': 'History',
  'nav.explore': 'Explore',
  'nav.account': 'Account',
  'nav.swap': 'Swap',

  // Account profile / username / language
  'account.profile': 'Profile',
  'account.profileHelper':
    'Email, extra addresses, invite and credit. Username is the last line.',
  'account.username': 'Username',
  'account.usernameHint':
    '3–24 characters, start with a letter, a–z and 0–9 only. Change at most once every 30 days.',
  'account.usernameCooldown': 'You can change your username again after {date}.',
  'account.usernameSave': 'Save',
  'account.usernameUpdate': 'Update',
  'account.usernameSaving': 'Saving…',
  'account.language': 'Language',
  'account.languageHelper':
    'UI language for this account. Chat bots stay English until channel translation ships.',
  'account.preferences': 'Preferences',
  'account.languageCurrent': 'Current',
  'account.languageSave': 'Save language',
  'account.languageSaving': 'Saving…',
  'account.languageSaved': 'Language saved.',
  'account.background': 'Background',
  'account.backgroundHint': 'Only you can see your background.',
  'account.backgroundDefault': 'Default',
  'account.backgroundWine': 'Wine',
  'account.backgroundGreen': 'Green',
  'account.backgroundGold': 'Gold',
  'account.backgroundYellow': 'Yellow',
  'account.backgroundWhite': 'White',
  'account.backgroundUpload': 'Upload an image',
  'account.backgroundDim': 'Dim',
  'account.backgroundReset': 'Reset to default',
  'account.backgroundSave': 'Save image',
  'account.backgroundSaving': 'Saving...',
  'account.backgroundPreview': 'Preview',

  // Home slides
  'home.overview': 'Overview',
  'home.claims': 'Claims',
  'home.go': 'Go',
  'home.recent': 'Recent',

  ...payEn,
  ...payerEn,
  ...walletEn,
  ...homeEn,
  ...swapEn,
  ...businessEn,
  ...exploreEn,
  ...tradeEn,
  ...tasksEn,
  ...projectsEn,
  ...accountTabsEn,
  ...chromeEn,
  ...titlesEn,
} as const;

const ko: Record<KoZhKey, string> = {
  'auth.signup.kicker': '시작하기',
  'auth.signup.title': 'Flizy 계정 만들기',
  'auth.signup.blurb':
    '가입 후 대시보드에서 WhatsApp 또는 Telegram Flizy 봇을 링크 코드와 함께 열 수 있습니다.',
  'auth.signup.step1': '계정, @username, 에이전트 지갑',
  'auth.signup.step2': '잠금 해제 PIN 설정 (필수)',
  'auth.signup.step3': '채팅·플랫폼(예: GitHub) 연결 후 클레임',
  'auth.signup.displayName': '표시 이름 (선택)',
  'auth.signup.displayNameHint':
    '한국어·중국어 등 원하는 언어로. 인사에 쓰입니다. @username과 다릅니다.',
  'auth.signup.displayNamePh': '어떻게 부를까요',
  'auth.signup.username': '사용자 이름 (필수)',
  'auth.signup.usernamePh': '영문·숫자만',
  'auth.signup.usernameHint':
    '결제 알림에 표시 (claimed by @you). 영문·숫자만. 30일에 한 번 변경. 송금 경로에는 쓰이지 않습니다.',
  'auth.signup.email': '이메일',
  'auth.signup.password': '비밀번호',
  'auth.signup.confirm': '비밀번호 확인',
  'auth.signup.submit': '계정 만들기',
  'auth.signup.submitting': '만드는 중...',
  'auth.signup.hasAccount': '이미 계정이 있나요?',
  'auth.signup.login': '로그인',
  'auth.signup.language': '언어',

  'auth.login.kicker': '다시 오신 것을 환영합니다',
  'auth.login.title': '로그인',
  'auth.login.blurb': '대시보드에서 신뢰 주소, WhatsApp, Telegram을 관리하세요.',
  'auth.login.email': '이메일',
  'auth.login.password': '비밀번호',
  'auth.login.submit': '로그인',
  'auth.login.submitting': '로그인 중...',
  'auth.login.newHere': '처음이신가요?',
  'auth.login.create': '계정 만들기',

  'nav.home': '홈',
  'nav.wallet': '지갑',
  'nav.history': '기록',
  'nav.explore': '탐색',
  'nav.account': '계정',
  'nav.swap': '스왑',

  'account.profile': '프로필',
  'account.profileHelper':
    '이메일, 추가 주소, 초대와 크레딧. 사용자 이름은 맨 아래 줄입니다.',
  'account.username': '사용자 이름',
  'account.usernameHint':
    '3–24자, 영문으로 시작, a–z·0–9만. 30일에 한 번만 변경할 수 있습니다.',
  'account.usernameCooldown': '{date} 이후에 다시 변경할 수 있습니다.',
  'account.usernameSave': '저장',
  'account.usernameUpdate': '변경',
  'account.usernameSaving': '저장 중…',
  'account.language': '언어',
  'account.languageHelper':
    '이 계정의 화면 언어입니다. 채팅 봇은 채널 번역 전까지 영어입니다.',
  'account.preferences': '환경설정',
  'account.languageCurrent': '현재',
  'account.languageSave': '언어 저장',
  'account.languageSaving': '저장 중…',
  'account.languageSaved': '언어가 저장되었습니다.',
  'account.background': '배경',
  'account.backgroundHint': '배경은 본인만 볼 수 있습니다.',
  'account.backgroundDefault': '기본',
  'account.backgroundWine': '와인',
  'account.backgroundGreen': '초록',
  'account.backgroundGold': '골드',
  'account.backgroundYellow': '노랑',
  'account.backgroundWhite': '흰색',
  'account.backgroundUpload': '이미지 올리기',
  'account.backgroundDim': '어둡기',
  'account.backgroundReset': '기본으로 되돌리기',
  'account.backgroundSave': '이미지 저장',
  'account.backgroundSaving': '저장 중...',
  'account.backgroundPreview': '미리보기',

  'home.overview': '개요',
  'home.claims': '클레임',
  'home.go': '바로가기',
  'home.recent': '최근',

  ...payKo,
};

const zh: Record<KoZhKey, string> = {
  'auth.signup.kicker': '开始',
  'auth.signup.title': '创建 Flizy 账户',
  'auth.signup.blurb':
    '注册后可在控制台打开 WhatsApp 或 Telegram 的 Flizy 机器人，链接码已填好。',
  'auth.signup.step1': '账户、@username、代理钱包',
  'auth.signup.step2': '设置解锁 PIN（锁定/解锁必需）',
  'auth.signup.step3': '连接聊天与平台（如 GitHub），领取冻结资金',
  'auth.signup.displayName': '显示名称（可选）',
  'auth.signup.displayNameHint': '可用中文、韩文等任意语言，用于称呼。不是 @username。',
  'auth.signup.displayNamePh': '我们如何称呼你',
  'auth.signup.username': '用户名（必填）',
  'auth.signup.usernamePh': '仅英文字母和数字',
  'auth.signup.usernameHint':
    '支付通知中显示（claimed by @you）。仅 a–z、0–9。每 30 天可改一次。不用于路由资金。',
  'auth.signup.email': '邮箱',
  'auth.signup.password': '密码',
  'auth.signup.confirm': '再次输入密码',
  'auth.signup.submit': '创建账户',
  'auth.signup.submitting': '创建中...',
  'auth.signup.hasAccount': '已有账户？',
  'auth.signup.login': '登录',
  'auth.signup.language': '语言',

  'auth.login.kicker': '欢迎回来',
  'auth.login.title': '登录',
  'auth.login.blurb': '打开控制台管理信任地址、WhatsApp 与 Telegram。',
  'auth.login.email': '邮箱',
  'auth.login.password': '密码',
  'auth.login.submit': '登录',
  'auth.login.submitting': '登录中...',
  'auth.login.newHere': '新用户？',
  'auth.login.create': '创建账户',

  'nav.home': '首页',
  'nav.wallet': '钱包',
  'nav.history': '记录',
  'nav.explore': '探索',
  'nav.account': '账户',
  'nav.swap': '兑换',

  'account.profile': '资料',
  'account.profileHelper': '邮箱、额外地址、邀请与积分。用户名在最后一行。',
  'account.username': '用户名',
  'account.usernameHint': '3–24 位，以字母开头，仅 a–z、0–9。每 30 天最多改一次。',
  'account.usernameCooldown': '可在 {date} 之后再次修改用户名。',
  'account.usernameSave': '保存',
  'account.usernameUpdate': '更新',
  'account.usernameSaving': '保存中…',
  'account.language': '语言',
  'account.languageHelper': '本账户的界面语言。聊天机器人在频道翻译上线前仍为英语。',
  'account.preferences': '偏好设置',
  'account.languageCurrent': '当前',
  'account.languageSave': '保存语言',
  'account.languageSaving': '保存中…',
  'account.languageSaved': '语言已保存。',
  'account.background': '背景',
  'account.backgroundHint': '只有你能看到自己的背景。',
  'account.backgroundDefault': '默认',
  'account.backgroundWine': '酒红',
  'account.backgroundGreen': '绿色',
  'account.backgroundGold': '金色',
  'account.backgroundYellow': '黄色',
  'account.backgroundWhite': '白色',
  'account.backgroundUpload': '上传图片',
  'account.backgroundDim': '变暗',
  'account.backgroundReset': '恢复默认',
  'account.backgroundSave': '保存图片',
  'account.backgroundSaving': '保存中...',
  'account.backgroundPreview': '预览',

  'home.overview': '概览',
  'home.claims': '待领',
  'home.go': '前往',
  'home.recent': '最近',

  ...payZh,
};

const id: Record<MessageKey, string> = {
  'auth.signup.kicker': 'Mulai',
  'auth.signup.title': 'Buat akun Flizy',
  'auth.signup.blurb':
    'Setelah mendaftar, dasbor membuka bot Flizy di WhatsApp atau Telegram dengan kode tautan Anda yang sudah terisi.',
  'auth.signup.step1': 'Akun, @username, dompet Flizy',
  'auth.signup.step2': 'Atur PIN buka kunci (wajib untuk mengunci dan membuka kunci)',
  'auth.signup.step3': 'Hubungkan chat dan platform (misalnya GitHub), klaim dana yang ditahan',
  'auth.signup.displayName': 'Nama tampilan (opsional)',
  'auth.signup.displayNameHint':
    'Boleh bahasa apa saja, misalnya Indonesia, Korea, atau Mandarin. Cara kami menyapa Anda. Bukan @username Anda.',
  'auth.signup.displayNamePh': 'Cara kami menyapa Anda',
  'auth.signup.username': 'Nama pengguna (wajib)',
  'auth.signup.usernamePh': 'hanya huruf dan angka',
  'auth.signup.usernameHint':
    'Nama Flizy Anda dalam pembayaran dan klaim (claimed by @you). Hanya a-z dan 0-9. Bisa diganti sekali setiap 30 hari. Tidak dipakai untuk mengarahkan uang.',
  'auth.signup.email': 'Email',
  'auth.signup.password': 'Kata sandi',
  'auth.signup.confirm': 'Ketik ulang kata sandi',
  'auth.signup.submit': 'Buat akun',
  'auth.signup.submitting': 'Membuat akun...',
  'auth.signup.hasAccount': 'Sudah punya akun?',
  'auth.signup.login': 'Masuk',
  'auth.signup.language': 'Bahasa',

  'auth.login.kicker': 'Selamat datang kembali',
  'auth.login.title': 'Masuk',
  'auth.login.blurb': 'Buka dasbor untuk mengelola orang tepercaya, WhatsApp, dan Telegram.',
  'auth.login.email': 'Email',
  'auth.login.password': 'Kata sandi',
  'auth.login.submit': 'Masuk',
  'auth.login.submitting': 'Sedang masuk...',
  'auth.login.newHere': 'Baru di sini?',
  'auth.login.create': 'Buat akun',

  'nav.home': 'Beranda',
  'nav.wallet': 'Dompet',
  'nav.history': 'Riwayat',
  'nav.explore': 'Jelajah',
  'nav.account': 'Akun',
  'nav.swap': 'Tukar',

  'account.profile': 'Profil',
  'account.profileHelper':
    'Email, alamat tambahan, undangan, dan kredit. Nama pengguna ada di baris terakhir.',
  'account.username': 'Nama pengguna',
  'account.usernameHint':
    '3 sampai 24 karakter, diawali huruf, hanya a-z dan 0-9. Bisa diganti paling banyak sekali setiap 30 hari.',
  'account.usernameCooldown': 'Anda bisa mengganti nama pengguna lagi setelah {date}.',
  'account.usernameSave': 'Simpan',
  'account.usernameUpdate': 'Perbarui',
  'account.usernameSaving': 'Menyimpan…',
  'account.language': 'Bahasa',
  'account.languageHelper':
    'Bahasa tampilan untuk akun ini. Bot chat tetap berbahasa Inggris sampai terjemahan obrolan tersedia.',
  'account.preferences': 'Preferensi',
  'account.languageCurrent': 'Saat ini',
  'account.languageSave': 'Simpan bahasa',
  'account.languageSaving': 'Menyimpan…',
  'account.languageSaved': 'Bahasa disimpan.',
  'account.background': 'Latar tampilan',
  'account.backgroundHint': 'Hanya Anda yang bisa melihatnya.',
  'account.backgroundDefault': 'Bawaan',
  'account.backgroundWine': 'Merah anggur',
  'account.backgroundGreen': 'Hijau',
  'account.backgroundGold': 'Emas',
  'account.backgroundYellow': 'Kuning',
  'account.backgroundWhite': 'Putih',
  'account.backgroundUpload': 'Unggah gambar',
  'account.backgroundDim': 'Redupkan',
  'account.backgroundReset': 'Kembalikan ke bawaan',
  'account.backgroundSave': 'Simpan gambar',
  'account.backgroundSaving': 'Menyimpan...',
  'account.backgroundPreview': 'Pratinjau',

  'home.overview': 'Ringkasan',
  'home.claims': 'Klaim',
  'home.go': 'Aksi cepat',
  'home.recent': 'Terbaru',

  ...payId,
  ...payerId,
  ...walletId,
  ...homeId,
  ...swapId,
  ...businessId,
  ...exploreId,
  ...tradeId,
  ...tasksId,
  ...projectsId,
  ...accountTabsId,
  ...chromeId,
  ...titlesId,
};

const TABLE: Record<LocaleCode, Partial<Record<MessageKey, string>>> = {
  en,
  ko,
  zh,
  id,
};

export function t(locale: LocaleCode, key: MessageKey, vars?: Record<string, string>): string {
  const s = TABLE[locale]?.[key] ?? TABLE.en[key] ?? key;
  if (!vars) return s;
  // One pass, values inserted as written: a typed amount such as "1$&" or "{unit}"
  // is shown as typed, never read as a replacement pattern or filled again.
  return s.replace(/\{(\w+)\}/g, (slot, name: string) => (Object.hasOwn(vars, name) ? vars[name] : slot));
}

/** Whether a language has its own text for a key, rather than the English t() falls back to. */
export function hasOwnText(locale: LocaleCode, key: MessageKey): boolean {
  return Object.hasOwn(TABLE[locale], key);
}

export { en, id };
