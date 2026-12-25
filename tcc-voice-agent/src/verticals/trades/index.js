// The trades this product knows, one file each: the catalogue that is sold, in the order in which the website shows it.
// Each file has three parts.
//   vertical: the words, the rules and the assistants of the trade. Its fields:
// short: one to three words for a button on the website. label: the full name, as in the console and the form.
// persona / personaHi / voice: the trade's own assistant, its name as it is shown and as it is spoken, and whether
// it speaks with a man's or a woman's voice unless the client chose otherwise.
// words: what callers of this trade say that a speech model does not expect, so that it hears them right.
// needs: what people ring about, each with the one question that shows the assistant knows the work.
// step / choice: the easy next step it offers, and how that sounds as a choice of two. No weekday: the office may be shut on it.
// promise: what to say to "do you guarantee it?". fees: how a price is spoken about. discreet: assistants of this trade whose reason
// for calling is nobody else's business, so that they first ask who has picked up. free: how it says that the first step costs
// nothing, where the business has ticked that (profile.firstFree). private: what callers say about their matter is left out of alerts,
// messages and leads (health, debts). link: the step is a link, not a time. asks: its first question.
//   business: an invented business of this trade, which visitors of the website talk to. Rich enough that it can answer;
//             the name begins with "Demo", and nothing in it belongs to anybody. visits: when people can come, where that is not simply
//             the opening hours; the diary of the example follows it.
//   open: what a visitor may say first.
import * as realEstate from './real-estate.js';
import * as transport from './transport.js';
import * as clinic from './clinic.js';
import * as education from './education.js';
import * as solar from './solar.js';
import * as automobile from './automobile.js';
import * as hospitality from './hospitality.js';
import * as caTax from './ca-tax.js';
import * as ecommerce from './ecommerce.js';
import * as manufacturing from './manufacturing.js';
import * as homeServices from './home-services.js';
import * as recruitment from './recruitment.js';
import * as travel from './travel.js';
import * as nbfc from './nbfc.js';
import * as salonFitness from './salon-fitness.js';
import * as insurance from './insurance.js';

export const TRADES = [
  realEstate, transport, clinic, education, solar, automobile, hospitality, // on a phone the website shows these first
  caTax, ecommerce, manufacturing, homeServices, recruitment, travel, nbfc, salonFitness, insurance,
];
