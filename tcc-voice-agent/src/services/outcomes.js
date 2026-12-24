// How a call ended, in one list, and what a plain "yes" means on it.
export const OUTCOMES = ['confirmed', 'enquiry', 'callback', 'hot_lead', 'needs_human', 'not_interested', 'already_paid', 'wrong_number', 'opt_out', 'no_response']; // "completed" is whatever is left

// These assistants never ask for a yes: they answer, find out what somebody needs or ask for a rating. "Theek hai" is
// good manners there, not an appointment, an order or a payment that somebody has confirmed.
const NO_YES_ASKED = ['receptionist', 'lead_qualify', 'reactivation', 'feedback', 'cart_recovery'];
export const asksForYes = (agentKey) => !NO_YES_ASKED.includes(agentKey);

// Did the person ask or want something? Either the engine's own AI says so, or their words do: a question, or a need
// ("GST registration karwana hai", "appointment chahiye", "how much do you charge"). `u` is what they said, in lower case.
const WISH = new RegExp('\\?|\\b(?:kya|kitn[aei]|kab|kaise|kaisa|kahan|kaun ?s[aei]|konsa|chahiye|chahiy|chahta|chahti|chahte|jaankari|jankari|pata karna|madad|enquiry|inquiry|enquire|information|interested|details|quotation|estimate'
  + '|how (?:much|many|do|can|to|long)|what (?:is|are|do|does)|when (?:can|will|is)|where (?:is|are)|which|can (?:i|you|we)|could you|do you|(?:i|we) (?:still )?(?:need|want)|i would like|zaroorat (?:hai|he|h)|jarurat (?:hai|he|h)|looking for|help me'
  + '|ke baare (?:me|mein)|(?:kar|karw|karv|banw|banv|len|jaann|poochh?|puchh?)a?n?[aei] (?:hai|he|hain|h|tha|thi|the))\\b|चाहिए|चाहिये|जानकारी|कितना|कितने|कितनी|कैसे|कब|क्या|करवाना|कराना|करना है|लेना है|पूछना|मदद|ज़रूरत है|जरूरत है');
const said = (v) => v === true || /^(?:true|yes|haan|1)$/i.test(String(v ?? '').trim());
export const wantsSomething = (u, f = {}) => !!String(f.intent ?? '').trim() || [f.interest_confirmed, f.still_interested, f.wants_link].some(said) || WISH.test(u);
