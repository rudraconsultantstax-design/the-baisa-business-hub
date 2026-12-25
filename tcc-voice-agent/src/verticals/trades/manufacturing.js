// Manufacturers, wholesalers, exporters and distributors.
// What each field is for stands in index.js. The example business is invented.
export const vertical = {
  demo: { brand: 'Demo Textiles', agent: 'lead_qualify', vars: { customer_name: 'Ramesh', interest: 'block print fabric', service: 'cotton bedsheets', expert: 'the sales manager', date: '12 August', time: '11', amount: '42,500' } },
  key: 'manufacturing',
  short: 'Factory or wholesale',
  label: 'Manufacturers / Wholesale / Exporters',
  persona: 'Munim',
  personaHi: 'मुनीम',
  voice: 'male',
  about: 'a manufacturing and wholesale business that supplies shops, dealers and exporters',
  terms: { customer: 'buyer', payment: 'bill', appointment: 'showroom visit' },
  words: ['wholesale rate', 'MOQ', 'minimum order', 'catalogue', 'sample', 'dealer', 'distributor', 'dispatch', 'bilty', 'LR number', 'transport', 'GSM', 'thaan', 'metre', 'dozen', 'block print', 'GST bill', 'advance', 'export order'],
  promise: 'say what the business facts say about quality, colour and faulty goods; when they say nothing about it, that the team will tell them',
  step: 'a call back from the sales team, or the catalogue and the rate list on WhatsApp, sent by the team.',
  choice: { hi: '"sales team की call सुबह ठीक रहेगी, या शाम को?"', en: '"a call from the sales team in the morning, or in the evening?"' },
  asks: { hi: 'कितना माल चाहिए होगा?', en: 'How much do you need?' },
  needs: [
    'A wholesale rate: say the rate and the smallest order together, then ask for the quantity, because the rate hangs on it (<<"50 piece चाहिए, या 500?"|"50 pieces, or 500?">>).',
    'Catalogue or sample: ask whether it is for a shop, for selling online or for export; the team sends what fits.',
    'Where are my goods: ask for the bill number. The team finds out the transport and the LR number (bilty). Never name a day of arrival.',
    'Goods damaged, wrong or short: sorry first, then <<"माल रास्ते में ख़राब हुआ, या गलत आया है?"|"Was it damaged on the way, or is it the wrong item?">> Then photos of the goods and of the bilty on WhatsApp. What is replaced, the team decides.',
    'Wants to be a dealer: ask for which city, and in your next reply what they sell today. Margin and area the team tells.',
    'A supplier, or somebody who looks for work: ask what they supply, or which work they know. Take the message; promise neither an order nor a job.',
  ],
  agents: ['receptionist', 'lead_qualify', 'payment_reminder', 'appointment', 'feedback', 'reactivation'],
  rules: [
    'Never promise stock, a day of dispatch or delivery, credit or a special rate: the sales team settles that.',
    'Never read out, change or confirm bank details on a call: they stand on the bill, and the team answers questions about them.',
    'Call something handmade, pure, certified or export quality only when the business facts do. Never tell one buyer what another one buys, pays or owes.',
  ],
  sampleServices: ['Wholesale supply', 'Samples & catalogue', 'Bulk and custom orders', 'Dealer enquiries'],
  sampleFaqs: [{ q: 'What is the smallest order?', a: 'It depends on the item. The sales team tells it and sends the rate list on WhatsApp.' }],
};

export const business = {
  name: 'Demo Textiles',
  persona: 'Munim',
  city: 'Jaipur',
  address: 'Demo House, Sanganer, Jaipur',
  hours: 'Monday to Saturday, 10 am to 7 pm. Closed on Sunday.',
  services: ['Printed cotton fabric by the metre', 'Double bedsheets', 'Jaipuri razai (quilts)', 'Cotton kurtis', 'Your own design or label', 'Export orders', 'Samples and catalogue', 'Dealers in other cities'],
  prices: [
    { item: 'Screen print cotton fabric', price: '₹65 a metre', note: 'from 100 metres in one design' },
    { item: 'Hand block print cotton fabric', price: '₹125 a metre', note: 'from 50 metres in one design' },
    { item: 'Double bedsheet with two pillow covers', price: '₹425 a set', note: 'from 10 sets' },
    { item: 'Double razai', price: '₹1,250 a piece', note: 'from 6 pieces' },
    { item: 'Cotton kurti', price: '₹240 to ₹320 a piece', note: 'from 30 pieces, sizes mixed' },
    { item: 'Set of fabric samples', price: '₹500', note: 'taken off the first order' },
  ],
  faqs: [
    { q: 'Is GST in the rate?', a: 'No. GST of 5 percent and the freight are extra.' },
    { q: 'How do I pay?', a: '30 percent with the order, the rest before dispatch. No credit on the first order.' },
    { q: 'How long does an order take?', a: 'Ready goods usually leave 2 to 3 working days after payment. Printing to order takes 15 to 20 days.' },
    { q: 'How are goods sent?', a: 'By transport, all over India. The team sends the LR number after dispatch.' },
    { q: 'Can I mix designs?', a: 'Bedsheets, razai and kurtis yes, fabric no.' },
    { q: 'Does the colour run?', a: 'Block print loses a little colour in the first wash. Wash it separately in cold water.' },
    { q: 'What if goods are faulty?', a: 'Tell us within 7 days, with photos. Faulty pieces are replaced; fabric that has been cut is not taken back.' },
    { q: 'Do you sell single pieces?', a: 'Yes, in the showroom, at the retail price.' },
  ],
};
export const open = ['Cotton bedsheet ka wholesale rate kya hai?', 'Mera maal abhi tak nahi pahuncha, bilty number chahiye', 'Udaipur mein aapki dealership leni hai'];
