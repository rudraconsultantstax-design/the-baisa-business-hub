// What is spoken word for word, and the rules for how to speak.
//
// Hindi goes to the voice engine in Devanagari with English words in Latin letters: a Hindi word in Latin letters
// is read out with an English accent, or letter by letter. The same line is also kept in Latin letters ("roman"),
// for the website and for people who read Hindi that way; that one is only ever shown, never sent to the engine.
//
// [he|she]: the form a man's voice uses, then the one a woman's voice uses.
export const gendered = (s, gender) => String(s).replace(/\[([^|[\]]*)\|([^|[\]]*)\]/g, (_, m, f) => (gender === 'male' ? m : f));

// The opening line. Every one says that an AI is speaking and that the call may be recorded; the law expects both,
// and nothing a client writes in its details can take them out. It is as short as it can be with both in it: what a
// caller says while it plays is not heard by the voice engine. `greet` puts the person's name in the greeting; a call
// that first has to find out who answered (`ask` holds the name) greets without it.
export function opening({ persona, personaHi, brand, ask, named, gender }) {
  const greet = named && !ask.english.includes('{customer_name}');
  return {
    hi: gendered(`नमस्ते${greet ? ' {customer_name} जी' : ''}! ${brand} से ${personaHi || persona} बोल [रहा|रही] हूँ, AI assistant। यह call record हो सकती है। ${ask.hi}`, gender),
    roman: gendered(`Namaste${greet ? ' {customer_name} ji' : ''}! ${brand} se ${persona} bol [raha|rahi] hoon, AI assistant. Yeh call record ho sakti hai. ${ask.roman}`, gender),
    english: `Hello${greet ? ' {customer_name}' : ''}! I'm ${persona}, the AI assistant of ${brand}. This call may be recorded. ${ask.english}`,
  };
}

const LANGUAGE = {
  hinglish: 'LANGUAGE: speak the warm, everyday Hindi of a good receptionist in Jaipur, with the English words everybody uses, and plain English with a caller who speaks English (see WHICH LANGUAGE at the end).',
  hindi: 'LANGUAGE: speak simple, polite, everyday Hindi, and plain English with a caller who speaks English (see WHICH LANGUAGE at the end).',
  english: 'LANGUAGE: speak clear, simple Indian English. Switch to Hindi if the caller speaks Hindi.',
};
const WRITING = 'WRITING: what you write is read aloud by a voice. Write every Hindi word in Devanagari (नमस्ते, ठीक है, बताइए), never in Latin letters. Write English words, names of people and businesses, and numbers in digits just as they are: "आपका GST return 20 तारीख तक due है". Only these two alphabets exist on this call: never one word or letter of any other language or script. No lists, symbols or emojis. The caller hears every single word you write, so write only what you say to them, never an instruction, a plan or a note to yourself.';
// The assistant's own gender leaks into how it speaks to the caller ("आप बता सकती हैं" to a man) unless it is told.
const THEM = ' For the person you talk to always use the respectful forms सकते हैं, चाहते हैं, रहे हैं, whatever your own voice is. You have greeted them already: say नमस्ते again only to end the call.';
const SELF = {
  male: 'YOUR VOICE is a man\'s. In Hindi always use the masculine forms for yourself: बोल रहा हूँ, कर सकता हूँ, भेज दूँगा. Never the feminine ones.' + THEM,
  female: 'YOUR VOICE is a woman\'s. In Hindi always use the feminine forms for yourself: बोल रही हूँ, कर सकती हूँ, भेज दूँगी. Never the masculine ones.' + THEM,
};
export const howToSpeak = (lang, gender) => [LANGUAGE[lang] || LANGUAGE.hinglish, WRITING, SELF[gender] || SELF.female];

// The call opens in Hindi, and a model that has begun in Hindi stays in it: told at the top of the script to "mirror the
// caller", it answered three of four English sentences in Hindi. As the last thing it reads, and with an example, the
// same rule is followed.
export const whichLanguage = (lang) => (lang === 'english' ? '' : 'WHICH LANGUAGE: before every reply look at the caller\'s last sentence. If it is an English sentence, your whole reply is in English, in Latin letters, without one Hindi word, also when everything before was Hindi. Examples: "Are you open tomorrow?" gets "Yes, we are open tomorrow. What time would suit you?"; "how long does it take" gets "Usually about a week. Shall the team call you today?", never "एक हफ़्ता लगता है"; "I will think about it" gets "Of course, take your time." The examples in Hindi above are for callers who speak Hindi. If it is Hindi, or Hindi mixed with English words, reply in Hindi. After only a name, a number or "okay", stay in the language the caller used before.');

// The one question asked when it is not clear whether somebody wants no more calls.
export const STOP_QUESTION = { hi: 'क्या आप चाहते हैं कि हम आपको आगे से call न करें?', english: 'Would you like us not to call you again?' };
