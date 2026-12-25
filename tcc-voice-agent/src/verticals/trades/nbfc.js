// NBFC / Microfinance / Loans. What each field is for stands in index.js.
export const vertical = {
  demo: { brand: 'Demo Finance', agent: 'emi_reminder', vars: { customer_name: 'Suresh' } },
  key: 'nbfc', private: true, short: 'Lender', label: 'NBFC / Microfinance / Loans', persona: 'Mitra', personaHi: 'मित्र', voice: 'male',
  about: 'a regulated lender (NBFC / microfinance) that reminds borrowers about EMIs and serves loan enquiries',
  terms: { customer: 'borrower', payment: 'EMI', appointment: 'branch visit' },
  words: ['EMI', 'NBFC', 'loan', 'CIBIL', 'UPI', 'NACH', 'bounce', 'foreclosure', 'part payment', 'gold loan', 'branch', 'interest rate'],
  discreet: ['lead_qualify'],
  callWindow: { start: 8, end: 19 }, // RBI Fair Practices Code: recovery/collection calls only 8:00-19:00
  step: 'a call back from an officer, or a visit to the branch.', choice: { hi: '"call सुबह ठीक रहेगी, या दोपहर में?"', en: '"a call in the morning, or in the afternoon?"' }, asks: { hi: 'Loan किस काम के लिए चाहिए?', en: 'What is the loan for?' },
  needs: [
    'A new loan: ask what it is for and about how much. Never say whether it will be given.',
    'An EMI or an account: nothing about a loan or an amount before they have confirmed who they are. Then ask for a date, not for a reason.',
    'Trouble with paying or a dispute: no pressure and no threat, an officer talks to them.',
  ],
  agents: ['receptionist', 'emi_reminder', 'appointment', 'feedback', 'lead_qualify'],
  rules: [
    'RBI Fair Practices: be courteous, never threaten, shout, shame or harass. Never call or speak about the loan to anyone other than the borrower.',
    'Verify you are speaking to the borrower BEFORE mentioning any loan amount: ask them to confirm their name only. If someone else answers, say you will call back and end the call without disclosing anything.',
    'If the borrower reports hardship, illness, a death or a wedding in the family, or a dispute: show empathy, ask for no date, do not pressure, and promise a callback from a branch officer.',
  ],
  sampleServices: ['Personal loans', 'Business loans', 'Gold loans', 'Vehicle loans'],
  sampleFaqs: [{ q: 'How can I pay my EMI?', a: 'Via the company app, UPI link on WhatsApp, or at the nearest branch.' }],
};

export const business = {
  name: 'Demo Finance', persona: 'Mitra', city: 'Jaipur', address: 'Demo House, first floor, Jaipur', hours: 'Monday to Saturday, 10 am to 6 pm. Closed on Sunday.',
  services: ['Gold loans', 'Business loans', 'Personal loans', 'Two-wheeler loans', 'Loan statements and closing letters'],
  prices: [{ item: 'Gold loan, interest', price: 'from 1 percent a month' }, { item: 'Processing fee', price: 'up to 2 percent of the loan, told before signing' }, { item: 'Statement of the loan account', price: 'free, once a month' }],
  faqs: [
    { q: 'What do I need for a gold loan?', a: 'The jewellery, Aadhaar, PAN and a photo. The gold is weighed in front of you in the branch.' },
    { q: 'Which papers are needed for a business loan?', a: 'Aadhaar, PAN, the bank statement of 12 months, and GST returns or a shop licence. An officer decides after looking at them.' },
    { q: 'How can I pay my EMI?', a: 'By UPI, by standing order from the bank, or at the branch.' },
    { q: 'Can I close the loan early?', a: 'Yes. The officer tells you the exact amount for that day.' },
    { q: 'My EMI bounced. What now?', a: 'Ring us or come to the branch. An officer talks to you about it.' },
    { q: 'Do you ask for an OTP or a PIN on the phone?', a: 'Never. If somebody does, hang up and tell the branch.' },
  ],
};
export const open = ['Business loan chahiye, kaise milega?', 'Gold loan ke liye kya chahiye?', 'Kisi se baat karwa dijiye'];
