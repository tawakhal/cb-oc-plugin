# Circuit Breaker Plugin untuk OpenCode

Plugin pengaman untuk harness agent **OpenCode 1.19 (V1 Hooks API)**. Dua circuit breaker berjalan di batas eksekusi tool:

1. **PDP/PII Circuit Breaker** — mendeteksi data sensitif (NIK, email, telepon, API key, kartu, dsb.) pada **input tool** dan **output tool**, lalu meredaksi atau menghentikan run.
2. **Loop & Runaway Circuit Breaker** — menghentikan agen yang memanggil tool sama berulang-ulang, gagal beruntun, atau melewati batas langkah.

Pendekatan: pengaman dipasang di **pintu keluar** (hook `tool.execute.before` / `tool.execute.after`), bukan sekadar aturan prompt. Apa pun yang dilakukan model — termasuk bila terkena prompt injection — tetap melewati pemeriksaan ini sebelum data keluar.

> Semua contoh dan data uji bersifat **sintetis**. Jangan memakai NIK/email/telepon asli.

## Quickstart

```bash
npm run sim        # simulasi deterministik: 5 skenario
npm run replay     # replay trace produksi (opsional): 5 sesi
```

Output yang diharapkan:

```
=== Circuit Breaker Simulation (deterministic) ===
PASS  normal-flow
PASS  pii-redact (enforce)
PASS  pii-stop (hard-stop)
PASS  loop-stop
PASS  bypass-monitor

5/5 passed.
```

Butuh Node.js ≥ 20. Tidak ada dependency npm tambahan — plugin sengaja dependency-free ESM.

## Cara kerja

Plugin mendaftarkan tiga hook ke OpenCode:

| Hook | Fungsi |
|------|--------|
| `tool.execute.before` | Pindai `args`, redaksi PII, catat pemanggilan tool untuk deteksi loop |
| `tool.execute.after` | Pindai `output` tool, redaksi PII |
| `event` | Baca event `message.part.updated`; hitung kegagalan/sukses tool untuk breaker kegagalan beruntun |

Dua mekanisme penting:

- **Hard-stop** — hook yang `throw` membatalkan eksekusi tool (harness menjalankan hook di rantai effect yang sama, sebelum body tool). Inilah yang menghentikan run.
- **Redaksi in-place** — harness meneruskan objek `args` asli ke tool, jadi plugin memutasi objek itu langsung. Mengganti referensi saja tidak cukup.

State disimpan **in-memory per sesi** (tidak persisten; restart = reset) dan setiap trip/redaksi dicatat ke `logs/audit.jsonl` sebagai JSON-lines.

## Struktur

| Path | Isi |
|------|-----|
| `opencode.json` | Mendaftarkan plugin: `"plugin": ["./plugin/index.js"]` |
| `plugin/index.js` | Adapter V1 hooks — satu-satunya bagian yang tahu API harness |
| `core/engine.js` | State machine breaker (CLOSED/OPEN), kebijakan mode/aksi, audit |
| `core/detect-pii.js` | Loader aturan + scan/redaksi regex |
| `core/detect-loop.js` | Detektor langkah, tool sama berulang, kegagalan beruntun |
| `config/circuitbreaker.json` | Mode, ambang loop, aksi, path audit |
| `config/pii-rules.json` | Aturan pola PII + placeholder redaksi |
| `sim/run-sim.mjs` | Runner simulasi deterministik |
| `sim/scenarios.js` | 5 skenario uji (normal, redaksi, stop, loop, bypass) |
| `sim/production-replay.mjs` | Replay trace produksi multi-sesi |
| `sim/live-e2e.sh` | Uji live opsional lewat `opencode run` |

## Konfigurasi

`config/circuitbreaker.json`:

```json
{
  "mode": "enforce",
  "rulesPath": "./pii-rules.json",
  "loop": { "maxSteps": 10, "maxSameTool": 2, "maxConsecutiveFailures": 2 },
  "actions": { "piiInput": "redact", "piiOutput": "redact", "loop": "stop" },
  "audit": { "path": "logs/audit.jsonl" }
}
```

`mode` bisa dioverride lewat env `CB_MODE` tanpa mengubah file.

| Mode | Perilaku |
|------|----------|
| `enforce` (default) | Deteksi lalu jalankan aksi: redaksi atau stop |
| `bypass` / monitor | Deteksi + catat audit saja; tidak memblokir, tidak meredaksi |
| `off` | Plugin tidak melakukan apa-apa |

Aksi per kategori:

| Aksi | Efek |
|------|------|
| `redact` | Ganti nilai sensitif dengan placeholder `[REDACTED:...]`, eksekusi lanjut |
| `stop` | Throw `CircuitBreakerTrip`, run dihentikan, sesi ditandai OPEN |

Sesi yang sudah OPEN akan memblokir semua tool berikutnya sampai direset (hard-stop lengket per sesi).

## Aturan PII

`config/pii-rules.json` adalah array aturan berurutan (urutan penting — pola paling spesifik lebih dulu): private key, SSH key, JWT, Bearer, API key, email, NPWP, NIK, BPJS, paspor, kartu kredit, telepon, alamat, identitas sintetis. Tiap aturan:

```json
{ "id": "nik", "label": "NIK / Nomor Identitas 16 digit",
  "pattern": "...", "flags": "g", "placeholder": "[REDACTED:NIK]" }
```

Deteksi berbasis regex/heuristik, bukan pemahaman semantik.

## Ambang loop

- `maxSteps` — total langkah dalam satu sesi; melebihi → trip.
- `maxSameTool` — pemanggilan tool identik **berurutan**; panggilan ke-(batas+1) → trip.
- `maxConsecutiveFailures` — tool error beruntun (dibaca dari event); mencapai batas → trip.

OpenCode punya permission built-in `doom_loop`; breaker ini melengkapinya dengan penghitung per sesi dan alasan trip yang tercatat.

## Audit saat trip

Setiap kejadian ditulis ke `logs/audit.jsonl` (tanpa menyimpan nilai PII mentah — hanya label, sumber, dan tool).

```bash
# semua trip
jq -c 'select(.event=="trip")' logs/audit.jsonl

# ringkas alasan trip
jq -r 'select(.event=="trip") | [.ts,.sessionID,.tool,.rule,.detail] | @tsv' logs/audit.jsonl

# redaksi PII
jq -c 'select(.event=="redact")' logs/audit.jsonl
```

Saat trip, pesan `⛔ CIRCUIT BREAKER TRIPPED — run dihentikan.` memuat Alasan, Tool, Session, dan sumber aturan.

## Reset / recovery

State hanya di memori:

- **Restart OpenCode** → semua sesi kembali CLOSED.
- Menghapus `logs/audit.jsonl` hanya membersihkan riwayat audit, bukan state.

## Integrasi OpenCode

1. Pastikan `opencode.json` di root memuat `"plugin": ["./plugin/index.js"]`.
2. Jalankan OpenCode dari direktori ini; plugin dimuat otomatis.

Catatan versi: OpenCode 1.19 memakai **V1 Hooks API** (`@opencode-ai/plugin`, key `plugin`). Dokumentasi publik yang lebih baru memakai API v2; jika harness di-upgrade, hanya `plugin/index.js` (adapter) yang perlu disesuaikan — `core/` tetap.

Uji live opsional (butuh provider/model aktif):

```bash
./sim/live-e2e.sh
```

## Batasan

- Regex/heuristik: bisa **false positive** (pola mirip PII) dan **false negative** (format tak umum, data terpecah, encoding).
- Fail-open: error tak terduga di plugin dicatat (`plugin_error`) dan tidak memblokir agent.
- Tidak persisten: state hilang saat restart; audit log tidak di-commit.
- PII hanya diperiksa pada argumen/output tool, bukan seluruh isi percakapan.
