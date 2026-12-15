// The hash covers the full paragraph, including URLs, numbers and punctuation.
// A changed paragraph must never inherit an older translation.
const literal = /\["[^"\r\n]+"\]|https?:\/\/[^\s<>"\]]+|\x60[^\x60\r\n]+\x60|\b(?:CVE|CWE|CVSS)-[0-9][A-Za-z0-9-]*\b|\bCSC[a-z0-9]{6,}\b|\b(?:no\s+)?[a-z]+(?:-[a-z]+){2,}\b|\b(?:IOS[ -]XE|NX-OS|IOS XR|Cisco|Firepower|Nexus|SNMPv3|ASA|FTD|FMC|ISE|WLC|ACI|Duo|SASE)\b|\b\d+(?:\.\d+)*(?:\([0-9A-Za-z.]+\)[0-9A-Za-z]*)*[A-Za-z]?(?:-\d[A-Za-z0-9.]*)?(?=[^A-Za-z0-9]|$)/gi;
const command = /^\s*(?:[\w.-]+(?:\([\w-]+\))?[#>]|[$#]\s|snmp-server\s|!\s*$)/i;
const hasWords = text => /[A-Za-z]{2,}/.test(text.replace(literal, ''));
const isCode = text => /^ipv[46] access-list [\w.-]+\n/i.test(text) || text.split('\n').every(line => !line.trim() || command.test(line) || !hasWords(line));

export function sourceEntries(values) {
  return (values || []).flatMap(value => value.replace(/\r\n?/g, '\n').split(/\n[ \t]*\n+/))
    .map(text => text.trim()).filter(Boolean)
    .map(text => ({text, lang: isCode(text) ? 'zxx' : 'en'}));
}

export async function lookupEntry(entry, dictionary) {
  if (entry.lang !== 'en' || !dictionary || !globalThis.crypto?.subtle) return entry;
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(entry.text));
  const key = Array.from(new Uint8Array(hash), n => n.toString(16).padStart(2, '0')).join('');
  const template = dictionary[key];
  if (typeof template !== 'string' || !/\p{Script=Han}/u.test(template)) return entry;
  const links = entry.text.match(/\["[^"\r\n]+"\]/g) || [];
  const refs = Array.from(template.matchAll(/\{(\d+)\}/g), m => Number(m[1]));
  if (refs.length !== links.length || !links.every((_, i) => refs.includes(i))) return entry;
  return {text: template.replace(/\{(\d+)\}/g, (_, i) => links[Number(i)]), lang:'zh-Hant'};
}

export function languageCounts(groups) {
  const entries = groups.flatMap(group => Object.values(group).flat());
  const count = lang => entries.filter(entry => entry.lang === lang).length;
  return {translated:count('zh-Hant'), pending:count('en'), code:count('zxx')};
}

const placeholder = /ZXQ\s*(\d+)\s*QXZ/gi;
async function translateLine(line, translator, signal) {
  if (command.test(line) || !hasWords(line)) return line;
  if (/ZXQ\d+QXZ/i.test(line)) throw Error('Ambiguous literal');
  const literals = [];
  const masked = line.replace(literal, value => 'ZXQ' + (literals.push(value) - 1) + 'QXZ');
  if (Number.isFinite(translator.inputQuota) && typeof translator.measureInputUsage === 'function' &&
      await translator.measureInputUsage(masked, {signal}) > translator.inputQuota) {
    throw Error('Input exceeds language pack quota');
  }
  const output = await translator.translate(masked, {signal});
  const prose = output.replace(placeholder, '');
  if (!/\p{Script=Han}/u.test(prose) || /https?:\/\/|\bCVE-\d|\d+\.\d+|[Zz][Xx][Qq]|[Qq][Xx][Zz]|[\uFFFD软体发这无应险虽为补说时务动态机开闭设级译]/.test(prose)) {
    throw Error('Translation cannot be verified');
  }
  let restored = 0;
  const result = output.replace(placeholder, (_, n) => {
    if (Number(n) !== restored || restored >= literals.length) throw Error('Unexpected placeholder');
    return literals[restored++];
  });
  if (restored !== literals.length) throw Error('Missing literal');
  return result;
}

export async function translateEntry(entry, translator, signal) {
  if (entry.lang !== 'en') return entry;
  signal.throwIfAborted();
  const lines = [];
  try {
    for (const line of entry.text.split('\n')) {
      signal.throwIfAborted();
      lines.push(await translateLine(line, translator, signal));
    }
    if (!lines.join('').match(/\p{Script=Han}/u)) return entry;
    return {text:lines.join('\n'), lang:'zh-Hant', machine:true};
  } catch (error) {
    if (signal.aborted) throw error;
    return entry;
  }
}
