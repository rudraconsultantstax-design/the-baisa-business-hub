// Hindi script to the spelling the rules read. On real calls the transcriber writes Hindi in Devanagari and English
// words in either script ("मुझे दोबारा call मत करना", "मुझे दोबारा कॉल मत करना"), while the rules in
// services/analysis.js and services/compliance.js know Hindi as people type it: "mujhe dobara call mat karna".
// romanise() turns the one into the other. A word the rules look for is in the list below with the spelling THEY use;
// any other word is spelled out letter by letter, close to how it would be typed. It is only ever used for reading:
// what the engine sent is stored and shown as it came.

// "spelling: how the transcriber may write it". Nukta, chandrabindu and old spellings (चाहिये, गयी, बन्द) need no entry
// of their own, see keyOf. Words that come out right letter by letter (मत, करो, आप, बताओ, शाम) are not listed.
const WORDS = `
call: कॉल काल कोल कौल | calls: कॉल्स कॉलें कॉलों | calling: कॉलिंग | caller: कॉलर | callback: कॉलबैक | phone: फोन | phones: फोनों | number: नंबर नंबरों
contact: कॉन्टैक्ट कांटेक्ट कॉन्टेक्ट | message: मैसेज मेसेज | whatsapp: व्हाट्सएप व्हाट्सऐप वॉट्सऐप वॉट्सएप वाट्सएप व्हाट्सअप | sms: एसएमएस | dnd: डीएनडी | block: ब्लॉक ब्लाक
delete: डिलीट डिलिट | remove: रिमूव | spam: स्पैम | unsubscribe: अनसब्सक्राइब | report: रिपोर्ट | please: प्लीज प्लीस | sorry: सॉरी | thank: थैंक | thanks: थैंक्स | you: यू
thank you: थैंक्यू थैंकयू | yes: यस | ok: ओके | hello: हेलो हैलो | sir: सर | madam: मैडम मैम | bye: बाय | interested: इंटरेस्टेड इंट्रेस्टेड इन्टरेस्टेड | interest: इंटरेस्ट इंट्रेस्ट
already: ऑलरेडी | wrong: रॉन्ग रोंग रॉंग | permission: परमिशन | consent: कंसेंट | time: टाइम | urgent: अर्जेंट अर्जंट | notice: नोटिस नोटीस | deadline: डेडलाइन | last: लास्ट | date: डेट | payment: पेमेंट
paid: पेड | confirm: कन्फर्म कंफर्म | confirmed: कन्फर्म्ड | cancel: कैंसिल कैंसल केंसिल | refund: रिफंड | manager: मैनेजर | senior: सीनियर | officer: ऑफिसर अफसर
complaint: कंप्लेंट कंपलेंट | complain: कंप्लेन | busy: बिजी बीजी | meeting: मीटिंग | driving: ड्राइविंग | drive: ड्राइव | office: ऑफिस आफिस | home: होम | clinic: क्लिनिक क्लीनिक
hospital: अस्पताल | doctor: डॉक्टर डाक्टर | appointment: अपॉइंटमेंट अपॉइन्टमेंट अपॉइनमेंट | booking: बुकिंग | book: बुक | order: ऑर्डर आर्डर | delivery: डिलीवरी डिलिवरी
address: एड्रेस अड्रेस | details: डिटेल्स डिटेल | price: प्राइस | rate: रेट | bill: बिल | invoice: इनवॉइस | receipt: रिसीट | offer: ऑफर | offers: ऑफर्स | scheme: स्कीम | loan: लोन
emi: ईएमआई | gst: जीएसटी | itr: आईटीआर | ca: सीए | pan: पैन | tds: टीडीएस | account: अकाउंट एकाउंट | bank: बैंक | check: चेक | company: कंपनी | service: सर्विस | feedback: फीडबैक
rating: रेटिंग | star: स्टार | data: डेटा | record: रिकॉर्ड | records: रिकॉर्ड्स | recording: रिकॉर्डिंग | file: फाइल | system: सिस्टम | database: डेटाबेस | online: ऑनलाइन | mail: मेल
email: ईमेल | video: वीडियो | sales: सेल्स | team: टीम | staff: स्टाफ | computer: कंप्यूटर | machine: मशीन | human: ह्यूमन | fraud: फ्रॉड फ्राड | cheat: चीट | legal: लीगल | action: एक्शन
consumer: कंज्यूमर | court: कोर्ट | police: पुलिस पोलीस | minute: मिनट मिनिट | minutes: मिनट्स | second: सेकंड सेकेंड | hour: आवर | sunday: संडे | monday: मंडे | tuesday: ट्यूजडे
wednesday: वेडनेसडे | thursday: थर्सडे | friday: फ्राइडे | saturday: सैटरडे | tension: टेंशन | problem: प्रॉब्लम प्रोब्लम | perfect: परफेक्ट | great: ग्रेट | good: गुड | nice: नाइस
worst: वर्स्ट | helpful: हेल्पफुल | disturb: डिस्टर्ब | network: नेटवर्क | wife: वाइफ | mummy: मम्मी | out of: आउटऑफ | receive: रिसीव | connect: कनेक्ट | cut: कट | nahi: नहीं | main: मै
mein: में मे | mujhe: मुजे | humein: हमें हमे | humko: हमको | hum: हम | tumhe: तुम्हें | unhe: उन्हें | yeh: यह | woh: वह | hoon: हु | hai: हे | bhai: भाई | kyun: क्यों क्यूं
kyunki: क्योंकि | saamne: सामने | dobara: दुबारा | phir: फिर | aainda: आईंदा आयंदा | pehle: पहले | sham: साम | dopahar: दोपहर | roz: रोज | parso: परसों | somvar: सोमवार | mangalvar: मंगलवार
budhvar: बुधवार | guruvar: गुरुवार गुरूवार | shukravar: शुक्रवार | shanivar: शनिवार | ravivar: रविवार | tareekh: तारीख | karein: करें | dein: दें | lein: लें | dun: दूं | gayi: गई
wapas: वापिस | zaroorat: जरूरत जरुरत | zaroor: जरूर जरुर | zaroori: जरूरी जरुरी | accha: अच्छा अछा | acche: अच्छे | acchi: अच्छी | bahut: बहोत | kaato: काटो | kaatna: काटना | daalo: डालो
daalna: डालना | peecha: पीछा पिछा | maarna: मारना | maaro: मारो | pareshan: परेसान | naraz: नाराज | insaan: इंसान | dhanyavad: धन्यवाद धन्यबाद | sukoon: सुकून | maafi: माफी | keval: केवल
baaki: बाकी | kaafi: काफी | zyada: ज्यादा | jaankari: जानकारी | sehmati: सहमति | anumati: अनुमति | ijazat: इजाजत | haq: हक | adhikaar: अधिकार | gate: गेट | maine: मैंने | jeene: जीने
jeena: जीना | namaz: नमाज | dukaan: दुकान दूकान | gaadi: गाड़ी गाडी | gaana: गाना | awaaz: आवाज | maa: मां | biwi: बीवी | khatam: खत्म | fikar: फिक्र | vaasta: वास्ता | byaj: ब्याज
nayi: नई | doosra: दूसरा | doosre: दूसरे | doosri: दूसरी | sunai: सुनाई | bhalai: भलाई | dawai: दवाई | padhai: पढ़ाई | chhe: छह छः | pachaas: पचास | hazaar: हजार | lakh: लाख
my: माय | me: मी | back: बैक | tomorrow: टुमारो टुमॉरो | today: टुडे | right: राइट | now: नाउ | off: ऑफ | your: योर | take: टेक | done: डन | five: फाइव | income: इनकम | tax: टैक्स | summon: समन सम्मन
`;

// One spelling out of the many. फ़ comes as one sign or as two, so it is taken apart first. Then the nukta and the joiners
// are dropped, chandrabindu is written as anusvara, a nasal letter before a consonant too (बन्द, नम्बर), and the old
// endings -ये / -यी become -ए / -ई (चाहिये, गयी).
const keyOf = (w) => w.normalize('NFC').replace(/[\u093C\u200C\u200D]/g, '').replace(/\u0901/g, '\u0902').replace(/\u093E\u0945/g, '\u0949').replace(/\u0906\u0945/g, '\u0911')
  .replace(/म्(?=[पफबभ])|[नङञण]्(?=[क-घच-झट-ढत-ध])/g, '\u0902')
  .replace(/^(.+)ये(?=\u0902?(?:गा|गी|गे)?$)/, '$1ए').replace(/^(.+)यी(?=\u0902?$)/, '$1ई');
const DICT = new Map();
for (const entry of WORDS.split(/[|\n]/)) {
  const [spelling, forms] = entry.split(':');
  for (const f of (forms || '').trim().split(/\s+/)) if (f && !DICT.has(keyOf(f))) DICT.set(keyOf(f), spelling.trim());
}

// ---- letter by letter, for every other word ----
const CONSONANT = {
  क: 'k', ख: 'kh', ग: 'g', घ: 'gh', ङ: 'n', च: 'ch', छ: 'chh', ज: 'j', झ: 'jh', ञ: 'n', ट: 't', ठ: 'th', ड: 'd', ढ: 'dh', ण: 'n', त: 't', थ: 'th', द: 'd', ध: 'dh', न: 'n',
  प: 'p', फ: 'f', ब: 'b', भ: 'bh', म: 'm', य: 'y', र: 'r', ल: 'l', ळ: 'l', व: 'w', श: 'sh', ष: 'sh', स: 's', ह: 'h', // फ is nearly always an f on these calls: फाइल, माफ, सिर्फ
};
const VOWEL = { अ: 'a', आ: 'A', इ: 'i', ई: 'I', उ: 'u', ऊ: 'U', ऋ: 'ri', ए: 'e', ऐ: 'ai', ओ: 'o', औ: 'au', ऑ: 'o', ऍ: 'a', ऎ: 'e', ऒ: 'o' };
const SIGN = { 'ा': 'A', 'ि': 'i', 'ी': 'I', 'ु': 'u', 'ू': 'U', 'ृ': 'ri', 'े': 'e', 'ै': 'ai', 'ो': 'o', 'ौ': 'au', 'ॉ': 'o', 'ॅ': 'a', 'ॆ': 'e', 'ॊ': 'o' };
const VIRAMA = '\u094D', NUKTA = '\u093C';

function spell(word) {
  // The word as beats: { c: consonant, v: its vowel, own: a vowel letter of its own, n: nasal after it }. 'a' that is
  // only implied is kept apart ('~'), because Hindi drops it in speech: करना is "karna", not "karana".
  const beats = [];
  for (const ch of word.normalize('NFC')) {
    const last = beats[beats.length - 1];
    if (CONSONANT[ch]) beats.push({ c: CONSONANT[ch], v: '~', n: '' });
    else if (VOWEL[ch]) beats.push({ c: '', v: VOWEL[ch], n: '' });
    else if (!last) continue;
    else if (SIGN[ch]) last.v = SIGN[ch];
    else if (ch === VIRAMA) last.v = '';
    else if (ch === NUKTA) { if (last.c === 'j') last.c = 'z'; }
    else if (ch === '\u0902' || ch === '\u0901') last.n = 'n';
  }
  // From the end backwards: the implied vowel goes at the end of a word, and between two syllables that keep theirs.
  for (let i = beats.length - 1; i > 0; i--) {
    const b = beats[i], before = beats[i - 1], after = beats[i + 1];
    if (b.v !== '~' || b.n) continue;
    if (!after ? before.v || !/^[yrw]$/.test(b.c) : before.v && after.v && after.c) b.v = ''; // दर्द "dard", but केंद्र "kendra"
  }
  const syllables = beats.reduce((n, b) => n + (b.v ? 1 : 0), 0);
  let out = '';
  for (let i = 0; i < beats.length; i++) {
    const b = beats[i], next = beats[i + 1], prev = beats[i - 1];
    const closed = syllables === 1 && (next || b.n); // बात "baat", ठीक "theek", दूर "door" - but बताना "batana", मेरी "meri"
    let v = b.v;
    if (v === '~') v = 'a';
    else if (v === 'A') v = closed || (!b.c && i === 0) ? 'aa' : 'a'; // आप, आज, आना
    else if (v === 'I') v = !b.c && prev && prev.v === 'A' ? 'yi' : closed ? 'ee' : 'i'; // लगाई "lagayi"
    else if (v === 'U') v = closed ? 'oo' : 'u';
    else if (v === 'e' && !b.c && prev && /^(?:A|i|I|~|a)$/.test(prev.v)) v = 'ye'; // भेजिए "bhejiye", लगाए "lagaye"
    if (b.c === 'w' && /^[ie]/.test(v)) out += 'v'; // विकास, but वाला "wala"
    else if (b.c === 'j' && b.v === '' && next?.c === 'n' && word.includes('ज्ञ')) { out += 'g'; next.c = 'y'; } // ज्ञान "gyan"
    else out += b.c;
    out += v;
    if (b.n) out += next && /^[pbmf]/.test(next.c) ? 'm' : 'n';
  }
  return out;
}

// The rules read a time as digits ("7 baje", "20 tareekh", "10 minute"), the transcriber often writes it in words. "एक
// मिनट" and "दो मिनट" stay words: "just a moment" is not a time. On its own दो is mostly "give", so it stays "do".
const COUNTED = { एक: 1, दो: 2, तीन: 3, चार: 4, पांच: 5, पाँच: 5, छह: 6, छः: 6, छे: 6, सात: 7, आठ: 8, नौ: 9, दस: 10, ग्यारह: 11, बारह: 12, पंद्रह: 15, पन्द्रह: 15, बीस: 20, पच्चीस: 25, तीस: 30, डेढ़: '1:30', ढाई: '2:30' };
const AS_DIGITS = new RegExp(`(?<![\\u0900-\\u0963])(${Object.keys(COUNTED).join('|')})(?=\\s+(बजे|तारीख|मिनट|घंटे))`, 'g');
const digits = (w, _n, unit) => ((unit === 'मिनट' || unit === 'घंटे') && !(COUNTED[w] > 2) ? w : String(COUNTED[w]));

const RUN = /[\u0900-\u0963\u0970-\u097F\u200C\u200D]+/g; // a word: not the danda, not a digit
const TOUCHES = /[A-Za-z0-9]/;
// Latin text comes back unchanged. The full stop of Hindi becomes one the rules know, Hindi digits become digits.
export function romanise(text) {
  const t = String(text ?? '');
  if (!/[\u0900-\u097F]/.test(t)) return t;
  return t.replace(AS_DIGITS, digits).replace(/[\u0966-\u096F]/g, (d) => String(d.charCodeAt(0) - 0x0966)).replace(/[\u0964\u0965]/g, '.').replace(RUN, (w, at, all) => {
    const r = DICT.get(keyOf(w)) ?? spell(w);
    // "GSTका", "6बजे": written together, read apart
    return (at && TOUCHES.test(all[at - 1]) ? ' ' : '') + r + (TOUCHES.test(all[at + w.length] || '') ? ' ' : '');
  });
}
export const hasHindi = (text) => /[\u0900-\u097F]/.test(String(text ?? ''));
