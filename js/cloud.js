// Word Challenge — Student Accounts, Permissions (1-way / 2-way), Admin Dashboard & Optional Cloud Sync
// Supports 1,000+ concurrent students when connected to Supabase (free tier).
// Works smoothly in Local Mode out of the box before connecting Supabase.

const ACCOUNT_KEY = 'wc_account_v1';
const ADMIN_CONFIG_KEY = 'wc_admin_cfg_v1';
const LOCAL_STUDENTS_KEY = 'wc_students_registry_v1';

export const DEFAULT_ADMIN_CFG = {
  wordAddMode: 'both', // 'admin_only' (طرف واحد) | 'both' (طرفين: المعلم والطالب)
  adminPin: '1234',
  supabaseUrl: '',
  supabaseAnonKey: ''
};

export function loadAccount() {
  try {
    const raw = localStorage.getItem(ACCOUNT_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

export function saveAccount(account) {
  if (!account) localStorage.removeItem(ACCOUNT_KEY);
  else localStorage.setItem(ACCOUNT_KEY, JSON.stringify(account));
}

export function loadAdminConfig() {
  try {
    const raw = localStorage.getItem(ADMIN_CONFIG_KEY);
    return raw ? { ...DEFAULT_ADMIN_CFG, ...JSON.parse(raw) } : { ...DEFAULT_ADMIN_CFG };
  } catch {
    return { ...DEFAULT_ADMIN_CFG };
  }
}

export function saveAdminConfig(cfg) {
  localStorage.setItem(ADMIN_CONFIG_KEY, JSON.stringify(cfg));
}

export function canUserModifyWords(account, adminCfg) {
  if (account && account.role === 'admin') return true;
  return (adminCfg?.wordAddMode || 'both') === 'both';
}

export function currentMonthKey(date = new Date()) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`;
}

export function cleanWhatsApp(phone = '') {
  return String(phone).replace(/[^\d+]/g, '').trim();
}

export function buildWhatsAppUrl(phone, text = '') {
  let digits = String(phone || '').replace(/\D/g, '');
  if (!digits) return '#';
  // Common Egypt local format 01XXXXXXXXX -> 201XXXXXXXXX
  if (digits.length === 11 && digits.startsWith('01')) digits = '2' + digits;
  const q = text ? `?text=${encodeURIComponent(text)}` : '';
  return `https://wa.me/${digits}${q}`;
}

export function isCloudConfigured(adminCfg) {
  return Boolean(adminCfg?.supabaseUrl?.trim() && adminCfg?.supabaseAnonKey?.trim());
}

function getSupabaseHeaders(adminCfg) {
  return {
    apikey: adminCfg.supabaseAnonKey.trim(),
    Authorization: `Bearer ${adminCfg.supabaseAnonKey.trim()}`,
    'Content-Type': 'application/json',
    Prefer: 'resolution=merge-duplicates,return=minimal'
  };
}

/**
 * Registers / updates a student record both locally and (if configured) in Supabase.
 */
export async function syncStudentProgress({ account, adminCfg, stats }) {
  if (!account || account.role === 'admin') return;

  const record = {
    id: account.id,
    name: account.name || 'Student',
    whatsapp: cleanWhatsApp(account.whatsapp || ''),
    email: (account.email || '').trim().toLowerCase(),
    month: currentMonthKey(),
    monthly_reviewed: stats.monthlyReviewed || 0,
    total_correct: stats.totalCorrect || 0,
    total_wrong: stats.totalWrong || 0,
    xp: stats.xp || 0,
    streak: stats.streak || 0,
    words_count: stats.wordsCount || 0,
    last_active: new Date().toISOString()
  };

  // Always save to local registry so admin preview works even offline
  try {
    const raw = localStorage.getItem(LOCAL_STUDENTS_KEY);
    const list = raw ? JSON.parse(raw) : [];
    const idx = list.findIndex((s) => s.id === record.id || (record.email && s.email === record.email));
    if (idx >= 0) list[idx] = record;
    else list.unshift(record);
    localStorage.setItem(LOCAL_STUDENTS_KEY, JSON.stringify(list));
  } catch {
    // ignore storage quota errors
  }

  // If Supabase is configured, upsert directly via REST (handles 1,000+ concurrent students cleanly)
  if (isCloudConfigured(adminCfg)) {
    try {
      const url = `${adminCfg.supabaseUrl.trim().replace(/\/$/, '')}/rest/v1/students_progress`;
      await fetch(url, {
        method: 'POST',
        headers: getSupabaseHeaders(adminCfg),
        body: JSON.stringify(record)
      });
    } catch {
      // Fail silently offline; will re-sync on next review
    }
  }
}

/**
 * Fetches all students progress for the Admin Dashboard.
 */
export async function fetchStudentsForAdmin(adminCfg) {
  if (isCloudConfigured(adminCfg)) {
    try {
      const url = `${adminCfg.supabaseUrl.trim().replace(/\/$/, '')}/rest/v1/students_progress?select=*&order=monthly_reviewed.desc&limit=2000`;
      const res = await fetch(url, {
        headers: {
          apikey: adminCfg.supabaseAnonKey.trim(),
          Authorization: `Bearer ${adminCfg.supabaseAnonKey.trim()}`
        }
      });
      if (res.ok) {
        const rows = await res.json();
        return { source: 'cloud', students: rows };
      }
    } catch {
      // fallback to local
    }
  }
  try {
    const raw = localStorage.getItem(LOCAL_STUDENTS_KEY);
    return { source: 'local', students: raw ? JSON.parse(raw) : [] };
  } catch {
    return { source: 'local', students: [] };
  }
}

export function exportStudentsCSV(students) {
  const esc = (v) => {
    const s = String(v ?? '');
    return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const header = ['Name', 'WhatsApp', 'Email', 'Month', 'Monthly Reviewed', 'Accuracy %', 'XP', 'Streak', 'Last Active'].join(',');
  const rows = students.map((s) => {
    const c = Number(s.total_correct || 0);
    const w = Number(s.total_wrong || 0);
    const acc = c + w > 0 ? Math.round((c / (c + w)) * 100) : 0;
    return [s.name, s.whatsapp, s.email, s.month, s.monthly_reviewed, acc, s.xp, s.streak, s.last_active]
      .map(esc)
      .join(',');
  });
  return '\uFEFF' + [header, ...rows].join('\r\n');
}

export const SUPABASE_SQL_SCHEMA = `-- Run this SQL once in Supabase SQL Editor (Free Tier supports 1,000+ students!)
create table if not exists public.students_progress (
  id text primary key,
  name text not null,
  whatsapp text not null,
  email text default '',
  month text not null,
  monthly_reviewed integer default 0,
  total_correct integer default 0,
  total_wrong integer default 0,
  xp integer default 0,
  streak integer default 0,
  words_count integer default 0,
  last_active timestamptz default now()
);

create index if not exists idx_students_month on public.students_progress(month);
create index if not exists idx_students_reviewed on public.students_progress(monthly_reviewed desc);

alter table public.students_progress enable row level security;

-- Allow students to register/update progress and admin to read
create policy "allow_upsert_progress" on public.students_progress
  for all using (true) with check (true);
`;
