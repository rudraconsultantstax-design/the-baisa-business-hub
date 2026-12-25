// Coaching / Schools / Skill Institutes. What each field is for stands in index.js.
export const vertical = {
  demo: { brand: 'Demo Coaching', agent: 'lead_qualify', vars: { customer_name: 'Jain', interest: 'NEET foundation batch' } },
  key: 'education', short: 'Coaching or school', label: 'Coaching / Schools / Skill Institutes', persona: 'Guru', personaHi: 'गुरु', voice: 'male',
  about: 'an education institute running coaching classes, courses and admissions',
  terms: { customer: 'student or parent', payment: 'fee instalment', appointment: 'demo class' },
  words: ['NEET', 'JEE', 'CUET', 'CBSE', 'RBSE', 'foundation batch', 'demo class', 'test series', 'hostel', 'scholarship', 'admission', 'fees', 'nursery', 'school bus', 'TC', 'B.Tech', 'BBA'],
  step: 'a demo class or a visit.', choice: { hi: '"Demo सुबह रखें, या शाम को?"', en: '"a demo in the morning, or in the evening?"' }, asks: { hi: 'कौन सी class के लिए?', en: 'For which class?' },
  free: { hi: 'demo class free है', en: 'the demo class is free', label: 'The demo class is free' },
  needs: [
    'Admission or a batch: ask for which class or exam, then say the batch times and the range of the fee, then offer the demo.',
    'A school or a college: ask for the class or the course and the year, then offer a visit to the campus. Whether a seat is free, only the admission office says.',
    'A parent who rings for a child: talk to the parent, and never compare with another child or another institute.',
    'Results: only the ones in the business facts.',
  ],
  agents: ['receptionist', 'lead_qualify', 'appointment', 'payment_reminder', 'feedback', 'reactivation'],
  rules: ['Never guarantee results, ranks, selections or placements.', 'Be respectful to parents; speak to the parent for minors.'],
  sampleServices: ['Admissions', 'Demo classes', 'Batch timings', 'Fee plans'],
  sampleFaqs: [{ q: 'Is a demo class available?', a: 'Yes, a free demo class can be booked.' }],
};

export const business = {
  name: 'Demo Coaching', persona: 'Guru', city: 'Jaipur', address: 'Demo House, second floor, Jaipur', hours: 'Monday to Saturday, 8 am to 8 pm. Sunday only for tests.',
  services: ['NEET, class 11 and 12', 'JEE Main, class 11 and 12', 'Foundation batch, class 9 and 10', 'Batch for those who repeat the exam', 'Weekend doubt classes', 'Test series'],
  prices: [{ item: 'NEET or JEE, one year', price: '₹85,000, in up to four instalments' }, { item: 'Foundation batch, one year', price: '₹45,000' }, { item: 'Test series alone', price: '₹4,500' }, { item: 'Books and tests', price: 'included in the yearly fee' }],
  faqs: [
    { q: 'When do the batches start?', a: 'New batches start in April and July. The batch for repeaters starts in June.' },
    { q: 'What are the class timings?', a: 'Class 11 and 12 from 4 pm to 7 pm, repeaters from 8 am to 1 pm, foundation from 5 pm to 7 pm.' },
    { q: 'How many students are in a batch?', a: 'At most 40.' },
    { q: 'Is there a demo class?', a: 'Yes, three days, before you decide.' },
    { q: 'Is there a scholarship?', a: 'Yes, by a test on the first Sunday of the month: up to 40 percent off the fee.' },
    { q: 'Is there a hostel?', a: 'Not our own. The team gives you a list of hostels nearby.' },
    { q: 'What if my child leaves after a month?', a: 'The fee for the months that are left is paid back, less one month. It stands so on the form.' },
  ],
};
export const open = ['NEET ke batch kab shuru honge?', 'Kya demo class mil sakti hai?', 'Fees kitni hai?'];
