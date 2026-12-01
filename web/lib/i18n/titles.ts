/**
 * Browser tab titles, and the note on the legal pages.
 *
 * A tab title follows the visitor's language (the language cookie, read on
 * the server). The link-preview title and description stay English: a preview
 * fetch carries no cookie, and a shared link reads the same for everyone. A
 * title that is only data ("@name | Flizy", a task's own title) has no key.
 * The Terms and Privacy text stays English; a language with its own text for
 * legal.englishApplies shows that line above it.
 */

export const titlesEn = {
  'title.site': 'Flizy | Pay anyone with a phone number',
  'title.dashboard': 'Dashboard | Flizy',
  'title.login': 'Log in to Flizy',
  'title.signup': 'Create your Flizy account',
  'title.howItWorks': 'How Flizy works: send crypto on WhatsApp & Telegram',
  'title.docs': 'WhatsApp & Telegram crypto commands | Flizy',
  'title.terms': 'Terms of service | Flizy',
  'title.privacy': 'Privacy policy | Flizy',
  'title.people': 'People | Flizy',
  'title.claim': 'Claim | Flizy',
  'title.email': 'Stop emails | Flizy',
  'title.approve': 'Approve on Flizy',
  'title.approvePayment': 'Approve a payment on Flizy',
  'title.checkout': 'Checkout on Flizy',
  'title.pay': 'Pay on Flizy',
  'title.receipt': 'Receipt on Flizy',
  'title.receiptPaid': 'Paid {amount} on Flizy',
  'title.project': 'Project | Flizy',
  'title.profile': 'Profile | Flizy',
  'title.taskNotFound': 'Task not found',
  'legal.englishApplies': 'This page is in English, and the English version is the one that applies.',
} as const;

export type TitlesKey = keyof typeof titlesEn;

export const titlesId: Record<TitlesKey, string> = {
  'title.site': 'Flizy | Bayar siapa saja dengan nomor telepon',
  'title.dashboard': 'Dasbor | Flizy',
  'title.login': 'Masuk ke Flizy',
  'title.signup': 'Buat akun Flizy Anda',
  'title.howItWorks': 'Cara kerja Flizy: kirim kripto di WhatsApp & Telegram',
  'title.docs': 'Perintah kripto WhatsApp & Telegram | Flizy',
  'title.terms': 'Ketentuan layanan | Flizy',
  'title.privacy': 'Kebijakan privasi | Flizy',
  'title.people': 'Orang | Flizy',
  'title.claim': 'Klaim | Flizy',
  'title.email': 'Berhenti menerima email | Flizy',
  'title.approve': 'Setujui di Flizy',
  'title.approvePayment': 'Setujui pembayaran di Flizy',
  'title.checkout': 'Checkout di Flizy',
  'title.pay': 'Bayar di Flizy',
  'title.receipt': 'Tanda terima di Flizy',
  'title.receiptPaid': 'Dibayar {amount} di Flizy',
  'title.project': 'Proyek | Flizy',
  'title.profile': 'Profil | Flizy',
  'title.taskNotFound': 'Tugas tidak ditemukan',
  'legal.englishApplies': 'Halaman ini dalam bahasa Inggris, dan versi bahasa Inggris inilah yang berlaku.',
};
