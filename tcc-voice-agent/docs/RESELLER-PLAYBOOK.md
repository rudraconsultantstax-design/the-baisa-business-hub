# Reseller playbook

How to sell this, what it costs you, and what to say.

The plan prices and the margin sums below come from the software. The sales lines are suggestions: change them to fit what you know about your own market, and do not promise a client anything the software does not do.

## What you are selling

Not "AI". You are selling three outcomes a small business owner already wants:

1. **Calls get answered.** Evenings, Sundays, lunch, while the one receptionist is on another line.
2. **Reminders get made.** Appointments, due dates, deliveries, fees: the calls staff mean to make and do not.
3. **The owner knows who to call back.** One list each morning, with a summary of each call.

Lead with the first one. An owner who has lost a customer to a missed call remembers it.

Two features make these outcomes easier to see:

- **It books appointments during the call.** At nine in the evening a caller asks for a time, hears two or three that are free, and has one before hanging up. This is for a client on Bolna whose appointments are all in one diary: the one in the portal, or Cal.com.
- **A report on the 1st of each month.** Calls answered, how many of them while the business was closed, appointments booked, messages taken, minutes used. The owner reads on one page what the money was for, and you have a reason to talk once a month.

## Who to sell to first

Start where a missed call has an obvious price and the calls follow a pattern.

The trades stand in the order in which we would knock on doors. That order is our judgement of December 2026, from what buyers in India are reported to use; nearly all published results come from sellers of such software, so quote none of them as a promise. Ask about the prospect's own numbers instead.

| Trade | A question to open with | First assistant to switch on |
|---|---|---|
| Real estate developers and brokers | "An enquiry that comes at night or on Sunday: how long until somebody rings back?" | Receptionist, site-visit confirmation, both with the diary; then lead follow-up |
| Clinics, dental, diagnostics | "Last week, how many calls did the front desk not pick up? May we look at the missed-call list together?" | Receptionist with the diary, then appointment reminders |
| Schools, colleges, coaching | "During admissions, an enquiry after 6 pm: is it answered the same day?" | Receptionist, then fee reminders, lead follow-up |
| Solar installers | "How many days until a new enquiry has its site survey?" | Receptionist with the diary, then survey confirmation |
| Recruitment and staffing | "When a hundred people apply, how many can your team ring on the first day?" | Receptionist, interview reminders |
| Online shops with COD | "Of last month's returned COD parcels, how many got a call before dispatch?" | COD confirmation, failed-delivery rescue |
| Car dealers and workshops | "How long after a test-drive enquiry does the showroom ring?" | Receptionist with the diary, service reminders |
| Banquets, hotels, restaurants | "When the whole team is at a wedding, who picks up the phone for the next one?" | Receptionist, booking confirmation |
| Transport, logistics, packers and movers | "How many calls a day only ask where the truck is, and how many rate enquiries are missed meanwhile?" | Receptionist, pickup confirmation, payment reminders |
| Manufacturers and wholesalers | "Of the buyer enquiries from the portals, how many are rung within the hour?" | Receptionist, payment reminders |
| Home repairs and services | "In summer, when all technicians are out, who takes the call for the next job?" | Receptionist, booking confirmation, service reminders |
| Travel agents | "Who answers the package enquiry that comes in the evening?" | Receptionist, booking confirmation |
| CA and tax firms | "In the last week before the GST date, who answers the phone?" | Receptionist, then filing reminders |
| Lenders | "Who answers when a borrower rings after office hours?" | Receptionist. EMI reminders only with a 1600 number, see below |
| Salons and gyms, insurance agents | Only chains and larger offices: a single small shop seldom earns the fee back | Receptionist |

**A link for each trade.** `/demo/real-estate`, `/demo/transport`, `/demo/clinic` and so on open your website on that trade, ready to talk to: send it on WhatsApp instead of explaining. The names are the `vertical` keys in [API.md](API.md#clients), with `-` for `_`.

Four things to know before you promise a trade anything:

- **Lead follow-up is a sales call.** The software refuses it unless consent is on record for the number and, in production, the client's DLT details are on file and the call goes out from a number of the 140 series. Sell it only to a client who can show where its leads agreed to be called.
- **Lenders get shorter hours.** For a client in the loans trade the software places no outgoing call after 7 pm; with the default settings its calls go out from 9 am to 7 pm. Whether automated reminder calls suit a particular lender is for that lender and its advocate.
- **Banks, lenders and insurers need a 1600 number.** By a direction of TRAI of 19 November 2025, companies under the Reserve Bank may ring their customers, also to remind them, only from numbers of the 1600 series; the last of its dates for them was 1 March 2026. The software does not check this. Do not sell outgoing calls to such a client without a 1600 number and your advocate's word. [COMPLIANCE.md](COMPLIANCE.md#banks-lenders-and-insurers-the-1600-series) has the source and the insurers' date.
- **Couriers and logistics firms have a series of their own too: 1601**, for service calls such as a pickup or a delivery. The telecom companies had to bring such firms over to it by November 2026. Before you sell a transport client outgoing reminders, ask its telecom company which number they may go out from. Calls it only answers are not affected. [COMPLIANCE.md](COMPLIANCE.md#other-service-calls-the-1601-series) has the source.

Your own existing clients are the warmest list you have.

**What to say about the diary, and what not.** Say it before the client signs:

| Say | Do not say |
|---|---|
| "It books new appointments into your diary while the caller is on the line." | "It runs your diary." It cannot see, move or cancel earlier appointments. It takes a message, and a person does that |
| "All your appointments have to be in this one diary, also the ones you make at the desk." | "It works with your Google Calendar." It can show the diary there; it does not read what is blocked there |
| "It knows how many can run at the same time." | "Callers can choose their doctor." There is one diary for the business, with one length of appointment |
| "You get a WhatsApp for each new appointment, and for each caller who waits for you." (when that is set up, see [GO-LIVE.md](GO-LIVE.md), section 5) | "Your customers get a reminder." No call or message goes to the customer by itself. A reminder call is a list your client uploads, with the appointment assistant |
| "If you already use Cal.com, it books there." | "It works with any booking software." Cal.com is the only one. An event type that has to be paid for, or whose form has a list to choose from, cannot be booked on the phone |
| "Your customers can also ring it on WhatsApp, at no telephone charge." (when the client's WhatsApp number is connected) | "It rings your customers on WhatsApp." It only answers there |

If the client keeps a paper diary and will not change that, leave the diary off. The assistant notes the wished time, as before. A double booking costs you more than the feature brings.

## Plans and what they cost you

Prices before GST. Your cost is set in `COGS_PER_MIN` and defaults to ₹5.50 a minute. That default is an estimate for engine, telephony and model together. For comparison: Bolna's price list of December 2026 names 4 or 6 US cents a minute, depending on the models, with telephony on its Indian numbers included. That is about ₹3.70 or ₹5.50 at ₹92 to the dollar, before GST. A number is 5 dollars a month on top. **Measure your real figure in the first month** and change the setting; every margin number in the console follows it.

| Plan | Client pays / month | Minutes | Your cost if every minute is used | Gross profit | Margin |
|---|---|---|---|---|---|
| Reception | ₹6,000 | 500 | ₹2,750 | ₹3,250 | 54% |
| Growth | ₹16,000 | 1,500 | ₹8,250 | ₹7,750 | 48% |
| Scale | ₹40,000 | 4,000 | ₹22,000 | ₹18,000 | 45% |

A client that uses fewer minutes than its plan includes costs you less, so the margin on that client is higher. Extra minutes are ₹15, ₹12 and ₹10 against the same ₹5.50.

One-time setup: ₹15,000, ₹30,000, ₹60,000. It pays for onboarding and for tuning the facts in the first weeks. The software charges it once, on the first invoice issued for the month you choose on the client's page or for any later month.

**Ten clients on Growth is ₹1,60,000 a month** in recurring revenue, and ₹77,500 of gross profit if every minute is used at ₹5.50, before your own time.

The console marks a client "low" when its margin for the month is under 40%.

## Putting the price in the client's terms

Compare against the thing it replaces, not against other software.

- A receptionist works one shift and takes leave. Ask what theirs costs a month, and put the Reception plan's ₹6,000 beside it.
- For a clinic: "How many missed appointments a month would pay for this?"
- For COD: "If ten more orders a month are confirmed instead of returned, what is that worth in freight alone?"

Ask for their number, then do the sum in front of them.

## The demo (ten minutes)

Do it on their phone, not on slides.

**What you need first.** The full demo needs real calls: a voice engine connected, `DRY_RUN=false`, and a phone number connected to the receptionist in the console ([GO-LIVE.md](GO-LIVE.md)). In dry run nothing is dialled, so steps 2 to 5 cannot be shown on a phone; see "If you are still in dry run" below. Do not show it to anybody before your own firm has passed the [first test](FIRST-TEST.md).

1. **Before the meeting**: add them as a trial client with their real name, hours, two prices and three of their own questions and answers, and press **Set up assistants**. A number belongs to one client at a time, so keep a second rented number for demos and connect it to their account. Hold a practice call first: wrong facts show up there.
2. **Let them call it.** Hand them the number. They will try to break it. Good. If they take appointments, switch the diary on before the meeting, with their real opening times. Then they can book a time on this call, and you open the diary in the portal: the appointment is there. Cancel it afterwards.
3. **Have it call them.** Portal > **Calls** > **Place a call**, with an appointment or reminder assistant, to the owner's mobile. Fill in the blanks the dialog asks for.
4. **Ask them to say "manager se baat karni hai."** Then open the portal's **Overview** and show the slip of somebody who is waiting: the number, what they want, and "Asked for a person" beside **Why**.
5. **Ask them to say "mujhe call mat karna."** Show the number in the portal under **Do not call**. This is the moment the cautious owner relaxes.
6. **Show the report, then the bill.** Portal > **Report** shows this month so far; the calls you have just made are in it. Say that a short version comes on WhatsApp on the 1st, if you have set that up. Then Portal > **Invoices** shows the running month so far. For a trial that is the minutes used out of 100 and no charge; say that from the first paid month it becomes one GST invoice a month, with a link to open, print and pay it. A trial account has no issued invoice to open. If they ask to see one, show a printed sample; do not show another client's invoice, and do not issue an invoice to a made-up client on your live installation, because every issued invoice takes a number from your GST invoice series.

About step 5: that mobile number is now blocked for this client's account. You can take it off again from the client's page (**Phone number** > **Do not call** > **Remove from do-not-call list**, with a written reason), but the note that the person withdrew consent stays, so sales calls to it would need fresh consent. If the owner will later need calls from their own assistant on that mobile, it is simpler to do step 5 with a different phone.

Each call appears in the portal shortly after it ends, when the voice engine reports its result.

**If you are still in dry run.** Hold a practice call: client's page > **Practice call**. They talk to the assistant in your browser, with their own hours, prices and questions, and see the result a real call would have. It needs only a free AI key. Say plainly that the voice and the AI model on the phone are different ones. Microsoft Edge has the best free Hindi voices.

**The quickest way to show it** is the link for the trade (see [Who to sell to first](#who-to-sell-to-first)): the person talks to an example business of their own kind and sees the message at the end. After that comes the example portal on your own website, `/portal/example`: a made-up month of calls, appointments and messages, with nothing to sign in to, and an assistant to talk to. Send the link before you meet. The example is a dental clinic, whatever trade you are selling to; say so to an owner of another one. For his own trade, let him talk to the assistant: "Try it" on the home page can be switched to another trade. Everything in the example is invented and says so; do not present it as a client's results.

You can also show the screens. `node src/cli.js demo-data` fills every active client with sample calls, leads and usage for the current month, so the console and the portal look as they will in use (trial clients get none). That means every active client, your own account and real clients included: the sample calls appear in their call lists, statistics and usage, and so on their next invoice. Run it on a trial installation, never on one that has real clients. The command says how many sample calls it stored. When you place a call from the console or the portal, the dialog answers "Simulated. Calls are in dry run, so nothing was dialled": nobody's phone rings, and the logged call never gets a transcript or a result. Say so plainly; do not present sample data as a client's real calls. To let a prospect hear the real voice before you are live, use the voice engine's own dashboard.

## Objections

**"My customers will not talk to a machine."**
It says it is an AI assistant in its opening line, and a caller can ask for a person at any time; that request goes on the client's list of calls to follow up. Offer the trial: 100 minutes in all, with their own customers, then decide.

**"What if it says something wrong?"**
It is told to answer only from the facts you gave it, and to say "our team will confirm on WhatsApp" for anything else. Every script forbids legal, tax, medical and financial advice. You can read the exact script of every assistant before it takes a call (**Read script**), and ask it your own questions in a practice call. It is still an automated voice: it will sometimes mishear or get something wrong, so read the transcripts in the first weeks and correct the facts.

**"Is this legal? I do not want TRAI trouble."**
Do not answer yes or no; you are not their advocate. Say what the software does: outgoing calls only between 9 am and 9 pm India time; anyone who says "do not call" is blocked for that client once the call's result arrives, with no end date; sales calls are refused unless consent is on record and the client's DLT details are on file; at most three calls to one number in a day; every call is logged. Leave [COMPLIANCE.md](COMPLIANCE.md) with them and ask them to show it to their own advocate.

**"Too expensive."**
Go back to their number of missed calls. If the sum does not work on Reception, they are not a customer yet; do not discount to make it work.

**"We tried an IVR and people hated it."**
An IVR makes the caller do the work ("press 3"). This listens and answers. Let them call it.

**"Will it give away a time that is already taken?"**
Not if the time is taken in the diary it looks into. It looks again at the moment of booking, and two callers cannot get the last place. It cannot know of an appointment that stands only on paper or in another calendar.

**"How will I know that it is worth the money?"**
From the monthly report. It counts what happened: calls answered, calls while you were closed, appointments booked, messages, minutes. It does not say what a call was worth in rupees. That sum you do together.

**"What about my data?"**
Their customers' data is kept under their account, and their API key reads only their own records. After 90 days (a setting) the words of each call are erased: transcript, summary, the name given, captured details and the link to the recording. Appointments lose the name and the reason 90 days after their day. Phone numbers, call times and results, consent records and the do-not-call list are kept; one person's records can be erased on request at any time. The recordings themselves are held by the voice engine, and how long they are kept is set in that engine's dashboard, not by this software: check the setting before you quote a period. Put the periods you actually use in the agreement.

## Terms that protect you

These are in the [agreement template](legal/SERVICE-AGREEMENT-TEMPLATE.md), which your advocate must review before you use it:

- Three-month minimum, then monthly.
- Setup fee and first month in advance.
- The client is responsible for the lists it uploads and for consent on sales calls.
- You may suspend the service when an invoice is unpaid 15 days after its date.

The software does not enforce the first, second or fourth. Suspending is something you do: **More** > **Pause calling** on the client's page. A paused paying account is still invoiced its plan fee, and its incoming calls are still answered until you disconnect its number.

## Your first thirty days

| Week | Do |
|---|---|
| 1 | Go live on your own firm's number, with the [first test](FIRST-TEST.md). Its last table says when it is good enough to sell. If week 1 is not enough, take the time: the other weeks can wait. |
| 2 | Offer the free trial (100 minutes in all) to five existing clients you get on well with. Onboard each in person. |
| 3 | Sit with each for fifteen minutes. Look at their list of calls to follow up together, and at the diary if they use it. Ask what it got wrong. |
| 4 | Convert them. Open **Report** together. Ask each for one introduction. Write down the best real number from each (for example, how many calls were answered while they were closed) and use it in the next pitch. |

A trial does not end on a date. It ends when its 100 minutes are used, or when you set the account to **Paying** or **Closed**.

## Numbers to watch in the console

On a client's page:

- **Answer rate**: the share of outgoing calls that connected. A low figure often means the wrong time of day.
- **Calls to follow up.** If it grows, the client is not using the list; call them. It also holds the calls to check (someone may have asked not to be called) and requests about personal data, which should not wait.
- **Minutes used** against the plan. A client that keeps running over is ready to talk about the next plan.

On **Overview** and **Billing**:

- **Margin** per client. A figure marked "low" is under 40%: usually long calls on a small plan, or a cost per minute higher than you assumed.
