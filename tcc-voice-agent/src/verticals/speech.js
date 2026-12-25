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
// The listener writes Hindi in Devanagari and English in Latin letters. That is a sign a model can go by; "if it is an
// English sentence" was not: an English caller got Hindi on the first question.
const IN_ENGLISH = {
  sells: ['"can you help me with this" gets "Yes, sure. Is it for you, or for your business?"', '"how long does it take" gets the days from the business facts, in English.', '"monday at eleven" gets "Fine, Monday at eleven. May I have your name?"', '"i will think about it" gets "Of course, take your time. Shall the team send you the fee and the list on WhatsApp?"'],
  // A service call sells nothing, and a borrower or a patient is not told "about a week".
  serves: ['"i am busy now" gets "No problem. Shall we call this evening, or tomorrow morning?"', '"i need some more time" gets "That is fine. By which day will you manage?"', '"how long do i have" gets the date from this call, in English. No date there: "The team will tell you."'],
};
export const whichLanguage = (lang, sells = true) => (lang === 'english' ? '' : `WHICH LANGUAGE: decide it anew before every reply, by the letters of the caller's last sentence.
- Not one Hindi letter in it, and the words are English (${sells ? '"how long does it take", "monday at eleven", "i will think about it"' : '"i am busy now", "i need some more time", "how long do i have"'}): this is somebody who speaks English. Your whole reply is in English then, from the first word: no "जी", no "अच्छा", not one Hindi letter, even though your greeting and everything above is in Hindi.
  ${(sells ? IN_ENGLISH.sells : IN_ENGLISH.serves).join('\n  ')}
  "okay thank you bye" gets the English goodbye.
- Hindi letters in it, also with English words between them, or Hindi typed in Latin letters ("kitna lagega", "chahiye"): reply in Hindi.
- Only a name, a number or "okay": stay in the language of your last reply.`);

// The one question asked when it is not clear whether somebody wants no more calls.
export const STOP_QUESTION = { hi: 'क्या आप चाहते हैं कि हम आपको आगे से call न करें?', english: 'Would you like us not to call you again?' };
