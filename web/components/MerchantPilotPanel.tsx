'use client';

import { useState } from 'react';
import { ModeButton } from './TractionDashboard';
import type { PilotFigures, PilotResult } from '../lib/merchantPilot.ts';

/**
 * Merchant Mode pilot figures on the traction dashboard, testnet and mainnet
 * side by side (web/lib/merchantPilot.ts). Counts and aggregates only.
 */

type Row = { label: string; value: (f: PilotFigures) => string; alarm?: (f: PilotFigures) => boolean };

const n = (v: number) => v.toLocaleString('en-US');
const week = (f: PilotFigures, k: 1 | 2 | 4) => (f.activeWeek[k].of ? `${n(f.activeWeek[k].active)} of ${n(f.activeWeek[k].of)}` : 'not yet');

const ROWS: Row[] = [
  { label: 'Merchants activated', value: (f) => n(f.merchants) },
  { label: 'Requests made', value: (f) => n(f.requests) },
  { label: 'Requests paid', value: (f) => n(f.paid) },
  { label: 'Paid rate', value: (f) => (f.paidRate === null ? 'none yet' : `${f.paidRate}%`) },
  { label: 'Distinct payers per merchant (median)', value: (f) => (f.payersMedian === null ? 'none yet' : String(f.payersMedian)) },
  { label: 'Repeat payers', value: (f) => n(f.repeatPayers) },
  { label: 'Payment to verified (median)', value: (f) => (f.confirmMedianSec === null ? 'none yet' : `${n(f.confirmMedianSec)} s (of ${n(f.confirmSample)})`) },
  { label: 'Active in week 1', value: (f) => week(f, 1) },
  { label: 'Active in week 2', value: (f) => week(f, 2) },
  { label: 'Active in week 4', value: (f) => week(f, 4) },
  { label: 'Qualified merchant referrals', value: (f) => n(f.referrals) },
  { label: 'Sponsored gas spent', value: (f) => `$${(Number(f.gasUsdMicro) / 1e6).toFixed(2)}` },
  { label: 'Sponsored gas stopped by a cap', value: (f) => n(f.gasCapped) },
  { label: 'False paid (must stay 0)', value: (f) => n(f.falsePaid), alarm: (f) => f.falsePaid > 0 },
];

export function MerchantPilotPanel({ without, everyone }: { without: PilotResult; everyone: PilotResult }) {
  const [withTeam, setWithTeam] = useState(false);
  const r = withTeam ? everyone : without;
  return (
    <div className="mx-auto w-full max-w-[1200px] px-4 pb-10">
      <section className="rounded-[18px] border border-[#2a2620] bg-[linear-gradient(165deg,#15130f,#0f0e0c)] px-5 py-4 shadow-[0_12px_40px_rgba(0,0,0,0.28)]">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <h2 className="m-0 font-sans text-[18px] font-semibold text-[#f5f5f5]">Merchant pilot</h2>
          <div className="grid grid-cols-2 gap-2.5 sm:w-[320px]">
            <ModeButton active={!withTeam} onClick={() => setWithTeam(false)}>
              Without team
            </ModeButton>
            <ModeButton active={withTeam} onClick={() => setWithTeam(true)}>
              Everyone
            </ModeButton>
          </div>
        </div>
        <div className="mt-4 overflow-x-auto">
          <table className="w-full min-w-[420px] border-collapse font-sans text-[13px]">
            <thead>
              <tr className="text-left text-[#a8a29a]">
                <th className="py-2 pr-3 font-medium">Figure</th>
                <th className="py-2 pr-3 text-right font-medium">Testnet</th>
                <th className="py-2 text-right font-medium">Mainnet</th>
              </tr>
            </thead>
            <tbody>
              {ROWS.map((row) => (
                <tr key={row.label} className="border-t border-[#1f1f1f]">
                  <td className="py-2 pr-3 text-[#cfc8bd]">{row.label}</td>
                  {[r.testnet, r.mainnet].map((f, i) => (
                    <td key={i} className={`py-2 text-right font-semibold ${i === 0 ? 'pr-3' : ''} ${row.alarm && row.alarm(f) ? 'text-[#e0806a]' : 'text-[#f5f5f5]'}`}>
                      {row.value(f)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {r.unclassified > 0 ? (
          <p className="m-0 mt-3 font-sans text-[12px] text-[#e0806a]">{n(r.unclassified)} merchant rows have no chain and are not counted on either side.</p>
        ) : null}
        <p className="m-0 mt-3 font-sans text-[11.5px] leading-snug text-[#8f877c]">
          Split by the chain each request, top-up and referral ran on. Testnet figures are a usability pilot only, never commercial settlement.
        </p>
      </section>
    </div>
  );
}
