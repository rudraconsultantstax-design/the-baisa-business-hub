# Reseller playbook

How to sell this, what it costs you, and what to say.

## What you are selling

Not "AI". You are selling three outcomes a small business owner already wants:

1. **No call goes unanswered.** Evenings, Sundays, lunch, while the one receptionist is on another line.
2. **Reminders get made.** Appointments, due dates, deliveries, fees: the calls staff mean to make and do not.
3. **The owner knows who to call back.** One list each morning, with what each person said.

Lead with the first one. Every owner has lost a customer to a missed call and remembers it.

## Who to sell to first

Start where a missed call has an obvious price and the calls follow a pattern.

| Trade | The sentence that lands | First assistant to switch on |
|---|---|---|
| Clinics, dental, diagnostics | "How many appointment calls come after 7 pm?" | Receptionist, then appointment reminders |
| CA and tax firms | "In the last week before the GST date, who answers the phone?" | Receptionist, then filing reminders |
| Real estate | "Of last month's portal leads, how many got a call within five minutes?" | Lead follow-up, site-visit confirmation |
| E-commerce with COD | "What share of COD orders come back undelivered?" | COD confirmation, failed-delivery rescue |
| Coaching and schools | "During admissions, how many enquiries wait a day for a call back?" | Receptionist, lead follow-up |
| NBFC and lenders | "How many EMI reminder calls does one person make in a day?" | EMI reminders (note the 8 am to 7 pm rule) |

Your own existing clients are the warmest list you have. They already trust you with their compliance.

## Plans and what they cost you

Prices before GST. Your cost is set in `COGS_PER_MIN` and defaults to ₹5.50 a minute, an all-in estimate for engine, telephony and model. **Measure your real figure in the first month** and change the setting; every margin number in the console follows it.

| Plan | Client pays / month | Minutes | Your cost if every minute is used | Gross profit | Margin |
|---|---|---|---|---|---|
| Reception | ₹6,000 | 500 | ₹2,750 | ₹3,250 | 54% |
| Growth | ₹16,000 | 1,500 | ₹8,250 | ₹7,750 | 48% |
| Scale | ₹40,000 | 4,000 | ₹22,000 | ₹18,000 | 45% |

Most clients use well under their allowance, so real margins run higher. Extra minutes are ₹15, ₹12 and ₹10 against the same ₹5.50.

One-time setup: ₹15,000, ₹30,000, ₹60,000. This pays for the hour of onboarding and the first month of tuning. Waive it for a three-month prepayment rather than discounting the monthly fee.

**Ten clients on Growth is ₹1,60,000 a month** in recurring revenue, about ₹77,500 of gross profit at full usage, before your own time.

## Putting the price in the client's terms

Never compare against software. Compare against the thing it replaces.

- A receptionist in Jaipur costs ₹12,000 to ₹18,000 a month, works one shift, and takes leave. Reception is ₹6,000 and answers at 2 am.
- For a clinic: "If this saves three missed appointments a month, it has paid for itself."
- For COD: "If ten more orders a month are confirmed instead of returned, what is that worth in freight alone?"

Ask for their number, then do the sum in front of them.

## The demo (ten minutes)

Do it on their phone, not on slides.

1. **Before the meeting**: add them as a trial client with their real name, hours and three of their own questions and answers. It takes five minutes and changes the whole meeting.
2. **Let them call it.** Hand them the number. They will try to break it. Good.
3. **Have it call them.** Portal > Calls > Place a call, with an appointment or reminder assistant, to the owner's mobile.
4. **Ask them to say "manager se baat karni hai."** Then open the portal and show their own name at the top of **People to call back**, with what they said.
5. **Ask them to say "mujhe call mat karna."** Show the number on the do-not-call list. This is the moment the cautious owner relaxes.
6. **Show the invoice.** One page, GST split, their name on it. "This is all the paperwork there is."

Until your phone number is connected, steps 2 to 5 run in dry run from the console (simulated calls, real screens), and the ElevenLabs browser demo lets them hear the voice.

## Objections

**"My customers will not talk to a machine."**
It says it is an AI in its first sentence, and anyone can ask for a person at any time; that request goes to the top of your list. In practice people care about being answered. Offer the trial: 100 minutes, their own customers, then decide.

**"What if it says something wrong?"**
It can only state facts you gave it. Anything else it says "our team will confirm on WhatsApp". It never quotes a price or gives advice unless you put that in its facts. You can read the exact script of every assistant before it takes a call.

**"Is this legal? I do not want TRAI trouble."**
Calls go out only between 9 am and 9 pm. Anyone who says "do not call" is blocked on the spot. Sales calls are refused unless consent is on record. Every call is logged. Leave the one-page rules summary with them ([COMPLIANCE.md](COMPLIANCE.md)).

**"Too expensive."**
Go back to their number of missed calls. If the sum does not work on Reception, they are not a customer yet; do not discount to make it work.

**"We tried an IVR and people hated it."**
An IVR makes the caller do the work ("press 3"). This listens and answers. Let them call it.

**"What about my data?"**
Their customers' data stays under their account, is not used for anyone else, and is erased after 90 days. Recordings stay with the voice provider for the same period. It is in the agreement.

## Terms that protect you

All are in the [agreement template](legal/SERVICE-AGREEMENT-TEMPLATE.md):

- Three-month minimum, then monthly.
- Setup fee and first month in advance.
- The client is responsible for the lists it uploads and for consent on sales calls.
- Service is suspended, not argued about, when an invoice is 15 days overdue.

## Your first thirty days

| Week | Do |
|---|---|
| 1 | Go live on your own firm's number. Use it yourself. Fix the facts list until calls sound right. |
| 2 | Offer a free two-week trial to five existing clients you get on well with. Onboard each in person. |
| 3 | Sit with each for fifteen minutes. Look at their callback list together. Ask what it got wrong. |
| 4 | Convert them. Ask each for one introduction. Write down the best number from each ("31 calls answered after hours") and use it in the next pitch. |

## Numbers to watch in the console

- **Answer rate** on outgoing calls. Below 50% usually means the wrong time of day.
- **Waiting for a callback.** If it grows, the client is not using the list; call them.
- **Minutes used against plan.** Above 80% for two months: time to talk about the next plan.
- **Margin per client.** Anything flagged low is a client with long calls on a small plan.
