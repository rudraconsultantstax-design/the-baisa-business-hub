// Clinic / Dental / Diagnostics. What each field is for stands in index.js.
export const vertical = {
  demo: { brand: 'Demo Dental Clinic', agent: 'appointment', vars: { customer_name: 'Meena', expert: 'Dr. Gupta', date: '12 August', time: '11' } },
  key: 'clinic', private: true, short: 'Clinic', label: 'Clinic / Dental / Diagnostics', persona: 'Aarogya', personaHi: 'आरोग्या', voice: 'female',
  about: 'a medical clinic that books patient appointments and follow-ups',
  terms: { customer: 'patient', payment: 'bill', appointment: 'appointment' },
  words: ['OPD', 'appointment', 'root canal', 'scaling', 'braces', 'X-ray', 'ultrasound', 'sugar test', 'thyroid', 'CBC', 'fasting', 'home collection', 'report', 'follow-up', 'walk-in'],
  promise: 'say that the doctor explains what can be expected, and never promise a result', discreet: ['reactivation'],
  step: 'the earliest appointment that suits them.', choice: { hi: '"सुबह आ पाएँगे, या शाम को?"', en: '"in the morning, or in the evening?"' }, asks: { hi: 'कब से तकलीफ़ है?', en: 'Since when do you have it?' },
  free: { hi: 'पहला check-up free है', en: 'the first check-up is free', label: 'The first check-up is free' },
  needs: [
    'An appointment: ask since when they have the trouble, only to know how soon, and never comment on it. Then the time.',
    'For a child or an old person: ask the patient\'s name and age, one at a time.',
    'Fee, address and hours: say them at once, then offer a time.',
    'A report: ask in whose name it is; the team says when it is ready.',
    'A blood test, also at home: ask which test, then the area.',
  ],
  agents: ['receptionist', 'appointment', 'recall_reminder', 'payment_reminder', 'feedback', 'reactivation'],
  rules: ['Never give medical advice, diagnosis or medicine names. For symptoms say the doctor will advise.', 'If the caller describes an emergency (chest pain, heavy bleeding, breathing trouble, accident) tell them to go to the nearest hospital or call 112 immediately, and say nothing else.', 'Treat all health information as confidential; never discuss one patient with another person.'],
  sampleServices: ['General consultation', 'Dental check-up & cleaning', 'Skin & hair treatments', 'Lab tests & reports'],
  sampleFaqs: [{ q: 'Do I need an appointment?', a: 'Appointments are preferred so you do not have to wait; walk-ins are seen as time allows.' }],
};

export const business = {
  name: 'Demo Dental Clinic', persona: 'Aarogya', city: 'Jaipur', address: 'Demo House, near the metro station, Jaipur', hours: 'Monday to Saturday, 10 am to 2 pm and 5 pm to 9 pm. Closed on Sunday.', services: ['Check-up and cleaning', 'Root canal treatment', 'Braces and aligners', 'Tooth removal', 'Dental implants'],
  prices: [{ item: 'Check-up', price: '₹300' }, { item: 'Cleaning', price: 'from ₹1,200' }, { item: 'Root canal treatment', price: 'from ₹3,500, told after the check-up' }],
  faqs: [{ q: 'Do I need an appointment?', a: 'Yes, so that nobody has to wait. Pain and swelling are seen the same day.' }, { q: 'Is there parking?', a: 'Yes, in front of the building.' }, { q: 'Do you treat children?', a: 'Yes, from the age of three.' }],
};
export const open = ['Root canal ka kitna kharcha hai?', 'Do din se daant mein dard hai. Kal subah aa sakta hoon?', 'Kya clinic Sunday ko khula hai?'];
