/**
 * Account > Business and Account > Rewards.
 *
 * English and Indonesian. Korean and Chinese show the English until they are
 * translated (messages.ts falls back key by key).
 *
 * The business terms (business.term.*) are the lines of BUSINESS_TERMS
 * (web/lib/businessTerms.ts) at BUSINESS_TERMS_TRANSLATED. What an account
 * agrees to is the English: the page says so beside a translation, and shows
 * the English whenever the server's version is not the one translated here.
 * test/i18nCoverage.test.js holds the English here equal to those lines and to
 * the rewards note and how-to-earn line in lib/rewardsView.js.
 */

/** The BUSINESS_TERMS_VERSION the business.term.* lines translate. */
export const BUSINESS_TERMS_TRANSLATED = '2026-11-16-2';

export const businessEn = {
  'business.kicker': 'Business',
  'business.on': 'On',
  'business.title': 'Get paid for what you sell',
  'business.intro': 'Accept payments from your customers with low fees and full transparency.',
  'business.minFee': 'Minimum fee',
  'business.errLoad': 'Could not load Business. Try again shortly.',
  'business.errSave': 'Could not save. Try again.',
  'business.yourTerms': 'Your business terms',
  'business.terms': 'Business terms',
  'business.heading.1': 'Our fee',
  'business.heading.2': 'No fees for your customers',
  'business.heading.3': 'Where it applies',
  'business.heading.4': 'Transparent history',
  'business.heading.5': 'Turn it off anytime',
  'business.heading.6': 'Test network',
  'business.term.1': 'Flizy keeps 0.5% of each payment you receive while Business is on, and at least $0.01 on a payment. You get the rest.',
  'business.term.2': 'People who pay you pay the price you ask. They pay no fee.',
  'business.term.3':
    'The fee applies to payments sent to you in chat, through your pay link, and for your requests and pots. Checkout payments are not charged for now.',
  'business.term.4': 'Your history shows each payment, what Flizy kept, and what you received.',
  'business.term.5': 'You can turn Business off at any time. Payments after that are not charged. Fees already taken are not refunded.',
  'business.term.6': 'While Flizy runs on a test network, payments and fees are in test tokens, not real money.',
  'business.englishApplies': 'This is a translation. The English version is the one that applies.',
  'business.showEnglish': 'Show the English version',
  'business.isOn': 'Business is on.',
  'business.isOnSince': 'Business is on since {date}.',
  'business.offConfirm': 'Turn Business off? Payments you receive after this are not charged the business fee.',
  'business.keepOn': 'Keep it on',
  'business.turnOff': 'Turn off',
  'business.turnOffFull': 'Turn Business off',
  'business.agree': 'I have read these terms and agree to them.',
  'business.turnOn': 'Turn Business on',

  'rewards.kicker': 'Rewards',
  'rewards.title': 'Your rewards',
  'rewards.sub': 'Points you earn from Flizy fees.',
  'rewards.errLoad': 'Could not load your rewards. Try again shortly.',
  'rewards.total': 'Total balance',
  'rewards.points': 'points',
  'rewards.note': 'Points, not money, while Flizy is on testnet.',
  'rewards.recent': 'Recent activity',
  'rewards.filter.all': 'All activity',
  'rewards.filter.cashback': 'Cashback',
  'rewards.filter.referral': 'Referrals',
  'rewards.none': 'No rewards yet.',
  'rewards.howToEarn': 'You earn points on the fees you pay, when people you invite pay fees, and on your sales as a business.',
  'rewards.cashSwap': 'Cashback on a swap',
  'rewards.cashPayment': 'Cashback on a payment',
  'rewards.referral': 'Referral reward',
  'rewards.referralFrom': 'Referral reward: {who}',
  'rewards.business': 'Business reward',
  'rewards.adjustment': 'Adjustment',
  'rewards.pointsValue': '{points} points',
  'rewards.noneOfKind': 'Nothing of this kind in your latest rewards.',
  'rewards.latest': 'Showing your latest rewards.',
} as const;

export type BusinessKey = keyof typeof businessEn;

export const businessId: Record<BusinessKey, string> = {
  'business.kicker': 'Bisnis',
  'business.on': 'Aktif',
  'business.title': 'Dibayar untuk apa yang Anda jual',
  'business.intro': 'Terima pembayaran dari pelanggan Anda dengan biaya rendah dan sepenuhnya transparan.',
  'business.minFee': 'Biaya minimum',
  'business.errLoad': 'Tidak dapat memuat Bisnis. Coba lagi sebentar lagi.',
  'business.errSave': 'Tidak dapat menyimpan. Coba lagi.',
  'business.yourTerms': 'Ketentuan bisnis Anda',
  'business.terms': 'Ketentuan bisnis',
  'business.heading.1': 'Biaya kami',
  'business.heading.2': 'Tanpa biaya untuk pelanggan Anda',
  'business.heading.3': 'Kapan berlaku',
  'business.heading.4': 'Riwayat yang transparan',
  'business.heading.5': 'Matikan kapan saja',
  'business.heading.6': 'Jaringan uji',
  'business.term.1':
    'Flizy menahan 0.5% dari setiap pembayaran yang Anda terima selama Bisnis aktif, dan minimal $0.01 per pembayaran. Sisanya untuk Anda.',
  'business.term.2': 'Orang yang membayar Anda membayar harga yang Anda minta. Mereka tidak dikenai biaya.',
  'business.term.3':
    'Biaya berlaku untuk pembayaran yang dikirim kepada Anda di obrolan, melalui tautan pembayaran Anda, serta untuk permintaan dan pot Anda. Pembayaran checkout untuk sementara tidak dikenai biaya.',
  'business.term.4': 'Riwayat Anda menampilkan setiap pembayaran, berapa yang ditahan Flizy, dan berapa yang Anda terima.',
  'business.term.5': 'Anda bisa mematikan Bisnis kapan saja. Pembayaran setelah itu tidak dikenai biaya. Biaya yang sudah dipotong tidak dikembalikan.',
  'business.term.6': 'Selama Flizy berjalan di jaringan uji, pembayaran dan biaya menggunakan token uji, bukan uang sungguhan.',
  'business.englishApplies': 'Ini terjemahan. Yang berlaku adalah versi bahasa Inggris.',
  'business.showEnglish': 'Lihat versi bahasa Inggris',
  'business.isOn': 'Bisnis aktif.',
  'business.isOnSince': 'Bisnis aktif sejak {date}.',
  'business.offConfirm': 'Matikan Bisnis? Pembayaran yang Anda terima setelah ini tidak dikenai biaya bisnis.',
  'business.keepOn': 'Tetap aktifkan',
  'business.turnOff': 'Matikan',
  'business.turnOffFull': 'Matikan Bisnis',
  'business.agree': 'Saya telah membaca ketentuan ini dan menyetujuinya.',
  'business.turnOn': 'Aktifkan Bisnis',

  'rewards.kicker': 'Hadiah',
  'rewards.title': 'Hadiah Anda',
  'rewards.sub': 'Poin yang Anda dapat dari biaya Flizy.',
  'rewards.errLoad': 'Tidak dapat memuat hadiah Anda. Coba lagi sebentar lagi.',
  'rewards.total': 'Total saldo',
  'rewards.points': 'poin',
  'rewards.note': 'Poin, bukan uang, selama Flizy di testnet.',
  'rewards.recent': 'Aktivitas terbaru',
  'rewards.filter.all': 'Semua aktivitas',
  'rewards.filter.cashback': 'Cashback',
  'rewards.filter.referral': 'Referal',
  'rewards.none': 'Belum ada hadiah.',
  'rewards.howToEarn': 'Anda mendapat poin dari biaya yang Anda bayar, saat orang yang Anda undang membayar biaya, dan dari penjualan Anda sebagai bisnis.',
  'rewards.cashSwap': 'Cashback dari penukaran',
  'rewards.cashPayment': 'Cashback dari pembayaran',
  'rewards.referral': 'Hadiah referal',
  'rewards.referralFrom': 'Hadiah referal: {who}',
  'rewards.business': 'Hadiah bisnis',
  'rewards.adjustment': 'Penyesuaian',
  'rewards.pointsValue': '{points} poin',
  'rewards.noneOfKind': 'Tidak ada jenis ini di hadiah terbaru Anda.',
  'rewards.latest': 'Menampilkan hadiah terbaru Anda.',
};
