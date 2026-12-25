// What the voice engine's own AI is asked about every finished call, for both engines. The names are the ones the
// scripts list under CAPTURE; an assistant is only asked about its own. Each question says when an answer applies,
// because the model that answers it sees the transcript and nothing else.
const yesNo = (ask, yes, no = 'Anything else, or it was not said') => ({ kind: 'choice', ask, options: [{ value: 'true', when: yes }, { value: 'false', when: no }] });
const text = (ask) => ({ kind: 'text', ask: `${ask} Leave it empty if the person did not say.` });

export const QUESTIONS = {
  // Three answers, not two. People refuse calls in more ways than any list of phrases holds, so this answer is the
  // first thing that decides; the phrase rules in services/compliance.js are the net behind it. The wording was
  // tried with a small AI model on refusals and everyday replies it had not seen (docs/COMPLIANCE.md says how).
  opt_out: {
    kind: 'choice',
    ask: 'Does the person want to receive no more calls from this company? This includes everybody who asked not to be called again. Judge only what the person said, in any language and any wording. Direct: stop calling, do not call again, remove my number, I withdraw my consent, call mat karo, dobara phone mat karna, band karo. Indirect counts too: leave me in peace, you have no right to call, call again and I will complain, go to the police or to a lawyer, forget my number, I want nothing to do with you, how often must I say no.',
    options: [
      { value: 'true', when: 'They refused any further calls, directly or indirectly, threatened a complaint, the police or a lawyer over the calls, asked for the number or name to be taken off, withdrew consent, or said they are not interested and left it at that' },
      { value: 'unsure', when: 'They may have meant that but it is not clear, or they refused calls only at certain times, for some days, about one subject, or to another person or number' },
      { value: 'false', when: 'They did not refuse calls. Being busy now, asking for a call later, a missed or dropped call, or a complaint about a product, a bill, a delivery or somebody else is not a refusal of calls' },
    ],
  },
  needs_human: yesNo('Does a person from the team have to call back?', 'The person asked for a human, was upset or complained, or needed something the assistant could not do. An appointment or a talk that was booked on the call is no reason by itself'),
  name: text('The name of the person who called or was called, as they gave it.'),
  intent: text('In a few words: what did the person want?'),
  details: text('What did the person say about their case that the team needs for the next call: the business, the place, the number of months, the size, the class, the area? In a few words.'),
  needed_by: text('By when does the person need it, or which last date did they name?'),
  objection: text('What holds the person back from going ahead: the price, another provider, the time, somebody else who decides? In a few words.'),
  callback_time: text('When did the person ask to be called back? If somebody else picked up: when can the one who was meant be reached?'),
  // The assistant cannot send anything itself. What it promised, somebody of the team has to send, so they are told.
  to_send: { kind: 'text', ask: 'What was the person promised on this call that somebody of the team now has to send, on WhatsApp or otherwise? In a few words, with the matter named the way it was named on this call (which list of papers, which link, or that the team writes to them on WhatsApp first). Leave it empty if nothing was promised.' },
  lead_temperature: { kind: 'choice', ask: 'How ready is this person to buy or book?', options: [{ value: 'hot', when: 'Wants to go ahead now, or has a deadline' }, { value: 'warm', when: 'Interested, but not decided' }, { value: 'cold', when: 'Not interested, or only looking around' }] },
  interest_confirmed: yesNo('Did the person confirm that they are interested?', 'They said they are interested or want to go ahead'),
  still_interested: yesNo('Is the person still interested?', 'They said they still need help or want to go ahead'),
  budget_range: text('The budget or price range the person named.'),
  confirmed: yesNo('Did the person confirm the appointment, the visit, the booking or the pickup as it stands?', 'They said yes to the date and time given, or that the goods will be ready then'),
  new_preferred_time: text('If the person asked to move the appointment, the visit, the booking or the pickup: the new day and time they want.'),
  preferred_time: text('The day and time agreed for an appointment, a visit or a demo, or the one the person would like.'),
  identity_confirmed: yesNo('Did the person confirm that they are the one the call is for?', 'They said yes to the name'),
  promised_pay_date: text('The date by which the person promised to pay.'),
  already_paid: yesNo('Did the person say that they have already paid?', 'They said the payment was made'),
  dispute: yesNo('Does the person dispute the amount or the bill?', 'They said the amount is wrong, not theirs, or refused it with a reason'),
  hardship_or_dispute: yesNo('Did the person speak of difficulty in paying, or dispute the amount?', 'They said they cannot pay, asked for more time because of hardship, or said the amount is wrong'),
  rating: { kind: 'choice', ask: 'The rating from 1 to 5 the person gave.', options: ['1', '2', '3', '4', '5'].map((n) => ({ value: n, when: `The person gave ${n} out of 5` })) },
  comment: text('What the person said about the service, in one sentence.'),
  wants_collection: yesNo('Does the person want the team to collect the documents, or to ring about them?', 'They asked for the documents to be collected, or for help with them'),
  ready_by: text('The day by which the person said the documents will be ready or will be sent.'),
  documents_ready: yesNo('Did the person say that the documents are ready?', 'They said the documents are ready or already sent'),
  note: text('Anything the team should know from this call, in one sentence: when and how they paid, that nobody came, why they are not coming, that there are more boxes or more guests than booked.'),
  wants_booking: yesNo('Does the person want to book?', 'They agreed to book or asked for a slot'),
  order_confirmed: yesNo('Did the person confirm the order?', 'They said yes to the order'),
  address_confirmed: yesNo('Did the person confirm the address?', 'They said the address is right'),
  corrected_address: text('The new or corrected address, if the person gave one that differs from the one that was read out.'),
  cancel_reason: text('If the person wants to cancel: the reason they gave.'),
  wants_cancel: yesNo('Does the person want to cancel?', 'They said they no longer want it'),
  redelivery_day: text('The day the person wants the delivery.'),
  blocker: text('What kept the person from finishing the order.'),
  wants_link: yesNo('Does the person want the link sent?', 'They agreed to get the link or asked for it'),
};

// The questions of one assistant, in the order of its CAPTURE list.
export const questionsFor = (names) => names.map((key) => ({ key, ...(QUESTIONS[key] || text(`The value of "${key}" from the conversation.`)) }));
