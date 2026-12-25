// E-commerce / D2C / Retail (COD & NDR). What each field is for stands in index.js.
export const vertical = {
  demo: { brand: 'Demo Sarees', agent: 'cod_confirm', vars: { customer_name: 'Sunita', order_id: 'DS-1042', amount: '1,499', city: 'Jodhpur' } },
  key: 'ecommerce', short: 'Online shop', label: 'E-commerce / D2C / Retail (COD & NDR)', persona: 'Saathi', personaHi: 'साथी', voice: 'female',
  about: 'an online store that ships products across India, mostly with cash-on-delivery',
  terms: { customer: 'customer', payment: 'order amount', appointment: 'delivery slot' },
  words: ['COD', 'cash on delivery', 'order', 'refund', 'return', 'exchange', 'pincode', 'courier', 'size', 'tracking', 'delivery boy', 'UPI'],
  promise: 'say what the business facts say about colour, quality, warranty, return and exchange; when they say nothing about it, that the team will tell them',
  step: 'the link on WhatsApp, sent by the team, for somebody who wants to buy; for an order, that the team finds out and calls back.', choice: { hi: '"Link WhatsApp पर भिजवा दूँ, या पहले size देख लें?"', en: '"shall I have the link sent, or shall we look at the size first?"' }, link: true, asks: { hi: 'कौन सा size चाहिए?', en: 'Which size do you need?' },
  needs: [
    'Where is my order: ask for the order number or the mobile number it was placed with, read it back, and say that the team finds out where it is.',
    'Wants to buy: price, size or stock from the business facts, then the link.',
    'Return, exchange or something damaged: say sorry, ask for a photo on WhatsApp, and promise nothing beyond the policy.',
  ],
  agents: ['receptionist', 'cod_confirm', 'ndr_resolution', 'cart_recovery', 'feedback'],
  rules: ['Never promise refunds, replacements or delivery dates beyond the store policy in the business facts; otherwise say the support team will confirm.', 'For COD orders confirm that the customer will accept and pay on delivery, and that the address given with the order is right. Read back only what they change.'],
  sampleServices: ['Ethnic & western wear', 'Accessories', 'Cash on delivery', 'Easy returns'],
  sampleFaqs: [{ q: 'How long does delivery take?', a: 'Usually 3 to 7 working days depending on the pincode.' }],
};

export const business = {
  name: 'Demo Sarees', persona: 'Saathi', city: 'Jaipur', address: 'Demo House, Jaipur. Orders only online, no shop.', hours: 'Orders at any time. The team is there Monday to Saturday, 10 am to 7 pm.',
  services: ['Cotton sarees', 'Bandhej and leheriya sarees', 'Kurti sets', 'Dupattas', 'Cash on delivery all over India', 'Exchange within 7 days'],
  prices: [{ item: 'Cotton sarees', price: '₹799 to ₹1,499' }, { item: 'Bandhej and leheriya sarees', price: '₹1,299 to ₹2,999' }, { item: 'Kurti sets', price: '₹999 to ₹1,899' }, { item: 'Delivery', price: 'free from ₹999, otherwise ₹60' }, { item: 'Cash on delivery', price: '₹40 extra' }],
  faqs: [
    { q: 'How long does delivery take?', a: 'Usually 4 to 7 working days, depending on the pincode.' },
    { q: 'Can I return a saree I do not like?', a: 'It can be exchanged within 7 days if it is unused and has its tag. The courier picks it up for ₹80.' },
    { q: 'What if something is damaged?', a: 'Send a photo on WhatsApp within 2 days. It is replaced, and you pay nothing for that.' },
    { q: 'Is the colour the same as in the photo?', a: 'Close to it. Light and screen make a small difference, and hand-dyed pieces differ a little from each other.' },
    { q: 'Does the colour run in the wash?', a: 'Hand-dyed sarees lose some colour in the first two washes. Wash them alone in cold water.' },
    { q: 'Which sizes do the kurti sets come in?', a: 'From M to double XL.' },
    { q: 'Do you sell wholesale?', a: 'Yes, from 20 pieces. The team tells you the rates.' },
  ],
};
export const open = ['Mera order abhi tak nahi aaya', 'Saree pasand nahi aayi, wapas ho sakti hai?', 'Cash on delivery milega?'];
