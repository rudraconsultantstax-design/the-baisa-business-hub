// AC and appliance repair, plumber, electrician, pest control, cleaning, RO, painting.
// What each field is for stands in index.js. The example business is invented.
export const vertical = {
  demo: { brand: 'Demo Home Services', agent: 'booking_confirm', vars: { customer_name: 'Kavita', booking: 'AC service', date: 'Monday', time: '11' } },
  key: 'home_services',
  short: 'Home repairs',
  label: 'Home Services / AC & Appliance Repair',
  persona: 'Suvidha',
  personaHi: 'सुविधा',
  voice: 'female',
  about: 'a home service business that sends technicians for repairs, servicing, pest control and cleaning',
  terms: { customer: 'customer', payment: 'bill', appointment: 'technician visit' },
  words: ['AC', 'split AC', 'gas refill', 'inverter AC', 'RO', 'geyser', 'MCB', 'AMC', 'visit charge', 'technician', 'pest control', 'deep cleaning', 'plumber', 'electrician'],
  promise: 'say what the business facts say about the warranty on the work; whether a fault falls under it, the technician says after looking',
  step: 'a visit of the technician, on a day that suits them.',
  choice: { hi: '"technician सुबह आए, या शाम को?"', en: '"in the morning, or in the evening?"' },
  asks: { hi: 'घर कौन से area में है?', en: 'Which area are you in?' },
  needs: [
    'An AC that does not cool: <<"हवा आ रही है पर ठंडी नहीं, या हवा ही कम है?"|"Is air coming but not cold, or is there hardly any air?">> Then split or window. Never "the gas is finished": the technician looks for the leak first.',
    'Fridge, washing machine, geyser, RO: the company, and what it does now. A pipe: <<"पानी बह रहा है, या बस टपक रहा है?"|"Is the water running, or only dripping?">>',
    '"When can somebody come?": the area first. Only areas in the business facts are covered; for another one the team says. Then the day. With the name also the house number and the colony.',
    'The technician did not come: <<"माफ़ कीजिए, आपको इंतज़ार करना पड़ा। कितने बजे आना था?"|"I am sorry you had to wait. What time was he to come?">> Then whose name it is booked in; the team rings back. Never "he is on the way".',
    'The same trouble again after a repair: sorry, when it was repaired, then the warranty from the facts.',
    'Cleaning, painting, pest control: how many BHK, then <<"घर ख़ाली है, या आप लोग रह रहे हैं?"|"Is the house empty, or are you living in it?">>',
  ],
  agents: ['receptionist', 'booking_confirm', 'recall_reminder', 'feedback', 'payment_reminder', 'reactivation'],
  rules: [
    'Smell of cooking gas: say at once: touch no switch, not even the main switch, no flame, open the windows, go outside and call 1906 from there. Fire or somebody hurt: 112. Nothing else.',
    'Electric shock, sparks or a burning smell: do not touch the person or the machine; the main switch off only if they can reach it dry; 112 when somebody is hurt or it burns. Water running: close the main valve. Then the team.',
    'Never say what is broken or what the repair will cost before the technician has looked. Say that we are a brand\'s own service centre only when the business facts say so.',
  ],
  sampleServices: ['AC service and repair', 'Fridge and washing machine repair', 'Plumber and electrician', 'Deep cleaning and pest control'],
  sampleFaqs: [{ q: 'Is there a visit charge?', a: 'Yes. It is taken off the bill when the repair is done with us.' }],
};

export const business = {
  name: 'Demo Home Services',
  persona: 'Suvidha',
  city: 'Jaipur',
  address: 'Demo Workshop, near the main bus stand, Jaipur',
  hours: 'Every day, Sunday too, 8 am to 8 pm.',
  services: ['AC service, repair and fitting', 'Fridge, washing machine and geyser repair', 'RO service', 'Plumber and electrician', 'Pest control', 'Deep cleaning', 'Painting', 'Yearly contracts (AMC)'],
  prices: [
    { item: 'Technician visit', price: '₹199', note: 'taken off the bill when the repair is done with us' },
    { item: 'AC service', price: '₹599 split, ₹499 window' },
    { item: 'AC gas refill', price: 'from ₹2,500', note: 'the leak is looked for first' },
    { item: 'RO service', price: '₹399', note: 'filters are extra' },
    { item: 'AMC for one split AC', price: '₹2,499 a year', note: 'three services, no visit charge, parts extra' },
    { item: 'Cockroach treatment, 2 BHK', price: '₹1,299' },
    { item: 'Deep cleaning', price: 'from ₹4,499 for 2 BHK, from ₹5,999 for 3 BHK' },
  ],
  faqs: [
    { q: 'Which areas do you cover?', a: 'Mansarovar, Vaishali Nagar, Malviya Nagar, Jagatpura, Raja Park and C-Scheme.' },
    { q: 'What if I do not want the repair?', a: 'Then you pay only the visit, ₹199. The price comes before the work.' },
    { q: 'Is there a warranty?', a: '30 days on our work, for the same fault.' },
    { q: 'What is done in an AC service?', a: 'Filter, coil and drain are jet-washed and the cooling checked. About 45 minutes.' },
    { q: 'My AC is still under company warranty.', a: 'Then ring the company first. We are no brand\'s service centre.' },
    { q: 'Is pest control safe for children and pets?', a: 'The technician says beforehand how long they stay out.' },
    { q: 'How long does deep cleaning take?', a: 'A 2 BHK about 5 to 6 hours, with three people.' },
    { q: 'How do I pay?', a: 'After the work, by UPI, card or cash, with a bill.' },
  ],
};
export const open = ['AC chal raha hai par thanda nahi kar raha', 'Technician ko kal aana tha, abhi tak nahi aaya', '2 BHK ki deep cleaning ka kitna lagega?'];
