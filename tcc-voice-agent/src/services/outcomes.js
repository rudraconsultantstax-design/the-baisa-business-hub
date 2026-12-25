// How a call ended, in one list, and what a plain "yes" means on it.
export const OUTCOMES = ['confirmed', 'enquiry', 'callback', 'hot_lead', 'needs_human', 'not_interested', 'already_paid', 'wrong_number', 'opt_out', 'no_response', 'booked']; // "completed" is whatever is left; "booked" is never guessed from words, see afterBooking() in analysis.js

// These assistants never ask for a yes: they answer, find out what somebody needs or ask for a rating. "Theek hai" is
// good manners there, not an appointment, an order or a payment that somebody has confirmed.
const NO_YES_ASKED = ['receptionist', 'lead_qualify', 'reactivation', 'feedback', 'cart_recovery'];
export const asksForYes = (agentKey) => !NO_YES_ASKED.includes(agentKey);

// Did the person ask or want something? Either the engine's own AI says so, or their words do: a question, or a need
// ("GST registration karwana hai", "loan chaiye", "how much do you charge", "फीस बताइए"). What only sounds like one is
// left out: "Hello?", "haan ji, bataiye" (go on), "nahi aa sakta", "thanks for the information". Hindi letters have a
// list of their own, because \b does not see them.
const THANKS = '(?! ke liye (?:dhany|shuk|thank|thenk))', GO_ON = '(?<!(?:^|[.,?!|]|\\b(?:haan|haa|han|ha|ji|aap|toh?|hello|yes|ok|okay|achh?a|please)) ?)';
const WISH = new RegExp('\\b(?:' + [
  'kitn[aei]|kab(?! bhi)|kaise|kaisa|kahan(?! se)|kaun ?s[aei]|konsa|kya (?!hai\\b|hua\\b|kah|keh|bol|baat|kaam|naam|chal|kar rah)\\w+|notice|(?:hai|hain|ho) kya|(?:hai|hui|hua|milega) (?:ki|ya) nahin?',
  'chah?iy?e|chahiy|(?<!nahin? (?:\\w{1,12} )?)chaht[aei]|(?:kara?|kar[wv]a+|bana|banwa|banva|le|mil|bhar|aa|dikha|kharid|dekh|samajh|jaan|jan|poochh?|puchh?)n[aei] (?:hai|he|hain|h|tha|thi|the)',
  '(?:bhej|kar|kar[wv]a|de|dikha|bana|banwa) (?:do|dijiye|dijiyega|dena)|bhej(?:o|iye|iyega)|' + GO_ON + 'bata(?:o|iye|iyega| do| dijiye| dena)',
  '(?<!nahin? (?:\\w{1,12} )?)(?:mil|aa|ho|kar|kar[wv]a|bata|de) sakt[aei]|mileg[aei]|dekh rah[aei]|ke baa?re (?:me|mein)|ke liye (?:call|phone|fone) kiya|zaroorat (?:hai|he|h)|jarurat (?:hai|he|h)|interest (?:hai|he|h)',
  `jaan?kaa?ri${THANKS}|madad (?:kar(?:o|iye|na| do| dijiye)|ki zaroorat)|pata karna|enquiry|inquiry|enquire|interested|quotation|estimate|budget`,
  'how (?:much|many|do|can|to|long)|what (?:is|are|do|does)|when (?:can|will|is)|where (?:is|are)|which|can (?:i|you|we)|could you|do you|is there|are there|(?:i|we) (?:still )?(?:need|want)|(?:i would|i[\'’]?d) like',
  'send (?:me|us)|tell me (?:the|your|about|more|how|what)|calling (?:about|for|regarding)|yes please|looking for|help me|(?:information|details?) (?:about|on|regarding|chah?iy?e)',
].join('|') + ')\\b|' + [
  'चाहि[एये]|(?<!नहीं (?:\\S{1,15} )?)चाहत[ाीे]|जानकारी(?! के लिए (?:धन्य|शुक्र|थैंक))|मदद (?:कर(?:ो|िए|ें|ना)|की ज़?रूरत)|कितन[ाीे]|कैसे|(?:^| )कब(?: (?!भी)|$)|कहा[ँं] (?!से)|कौन ?स[ाीे]|क्या (?!कह|बोल|बात|है|हुआ|काम|नाम|चल|कर रह)\\S|(?:है|हैं|हो) क्या',
  '(?:कर|करा|करवा|बना|बनवा|ले|मिल|भर|आ|दिखा|समझ|जान|पूछ)न[ाीे] (?:है|हैं|था|थी|थे)|करवाना|कराना|पूछना|(?:भेज|कर|करवा|दे|दिखा|बना) (?:दो|दीजिए|दीजिये)|भेजिए|भेजो|नोटिस|के बारे में|के लिए (?:कॉल|फोन|फ़ोन) किया',
  '(?<!(?:^|[.,?!|।]|हाँ|हां|जी|आप|तो|हैलो|हेलो) ?)बता(?:इए|इये|ओ| दो| दीजिए| दीजिये)|(?<!नहीं (?:\\S{1,15} )?)(?:मिल|आ|हो|कर|करवा) सकत[ाीे]|मिलेग[ाीे]|(?:ज़|ज़|ज)रूरत है',
].join('|'));
// A question mark counts when more was asked than who is there.
const HELLO = new Set(('hello hallo helo hi haan haa han ha ji yes yeah ok okay kya kaun kon who what is this it sorry pardon boliye bolo bol bola bataiye kaha rahe raha rahi ho hai hain aap main baat kar kahan se na accha achha acha theek thik '
  + 'हैलो हेलो हलो हाँ हां जी कौन क्या है हैं हो बोलिए बोलो बोल बोला बताइए कहा कहाँ कहां से रहे रहा रही आप मैं बात कर ना अच्छा ठीक').split(' '));
const asks = (u) => u.split('?').slice(0, -1).some((q) => q.split(/[.!|।]/).at(-1).split(/[^\p{L}\p{M}\p{N}]+/u).some((w) => w && !HELLO.has(w)));
const NO_WISH = /^(?:no|none|false|nothing\b.*|general|other|unclear|unknown)?[^\p{L}\p{N}]*$/iu; // an engine that fills in the field all the same
const said = (v) => v === true || /^(?:true|yes|haan|1)$/i.test(String(v ?? '').trim());
export const wantsSomething = (u, f = {}) => !NO_WISH.test(String(f.intent ?? '').trim()) || [f.interest_confirmed, f.still_interested, f.wants_link].some(said) || WISH.test(u) || asks(u);
