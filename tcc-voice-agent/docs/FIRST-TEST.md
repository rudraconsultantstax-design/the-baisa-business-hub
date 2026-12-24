# First test: your own firm, before you sell

Test the assistant on your own firm's account first. Your own account is never invoiced, and nobody but you is let down when something goes wrong. Work through the three stages in order. Each one ends with a short list; go on when everything on it is true.

| Stage | What happens | What you need | What it costs |
|---|---|---|---|
| [1. In the browser](#stage-1-in-the-browser) | You talk to the assistant on your computer. No phone rings | A computer with a microphone, a free AI key | Nothing |
| [2. Your own mobile](#stage-2-your-own-mobile) | The assistant rings you, with its real voice | A Bolna account | Nothing at first: a new account starts with 5 dollars of free credit |
| [3. A real number](#stage-3-a-real-number) | Anybody can ring your assistant | A rented phone number and an identity check | The number is 5 dollars a month. Calls are 4 or 6 US cents a minute. The smallest payment to Bolna is 10 dollars, plus 18% GST |

The Bolna prices are the ones on its website in December 2026. Look there before you pay.

## Before you begin

- **Use made-up names, numbers and details in practice calls.** For listening, the browser sends what you say to its maker (Microsoft, Google or Apple). What is said also goes to the AI service, and on a free plan that service may use it.
- **Do not run the command `demo-data` on this installation.** It fills your own account with sample calls, and you could not tell them from real ones.
- "The server settings" below means the `.env` file, or the Environment box in Hostinger's Docker Manager. If somebody looks after the server for you, give that person these steps. After every change there the service has to be restarted.
- Commands are written as `node src/cli.js ...`. With Docker Compose, put `docker compose exec app` in front.

### Which steps send a real message to your team's phone

| Step | Does a message go out? |
|---|---|
| A practice call | No |
| **Send a test alert** on the Setup page | Yes, at once, to every alert way that is set up |
| **Send the test** after a practice call | Yes, if that conversation leads to a message. It begins with "Practice call:". The result also goes to your own software, if its address is set |
| **Send a test event** | Not to the phone. It goes to your own software, for example n8n. If that passes everything on to WhatsApp, you will see it there |
| Calls from stage 2 on (`DRY_RUN=false`) | Yes: every alert is real. So is the summary at 7 pm, on a day with calls or with somebody still waiting |
| Credit under 2 dollars (under 6 once a phone number is connected), or no backup for two days | Yes, once a day, from stage 2 on |

The first four work while calls are still simulated. Nothing in stage 1 rings a phone or writes to a customer.

## Stage 1: in the browser

**Costs nothing.**

### 1. Open the Setup page

Open `https://<your host>/admin`, sign in with your admin key and choose **Setup** in the menu. It lists 13 steps and works out by itself which are done. Under each open step stands what to do. After a change, press **Check again**.

For stage 1, four settings are needed on the server:

| Setting | What it is for |
|---|---|
| `AI_KEY` | Practice calls. Make a free key at aistudio.google.com/apikey (no card needed) or at console.groq.com |
| `TELEGRAM_BOT_TOKEN` and `TELEGRAM_CHAT_ID`, or another way from [GO-LIVE.md](GO-LIVE.md), section 5 | Alerts to your team |
| `BACKUP_KEY` | The daily backup. A long random text: `openssl rand -hex 32`. Keep a copy of it away from the server |
| `SELLER_GSTIN` | Your invoices. Not needed for calls |

Leave `DRY_RUN=true` for now: calls stay simulated.

### 2. Read what the assistant knows

**Clients** > your own account > **Edit details**, the part "What the assistant knows". The assistant says only what stands there, so this list matters more than anything else.

- [ ] The note "These are samples, and callers are told them" on your account's page is gone. While it is there, callers hear opening hours, services or answers that nobody at your firm has written.
- [ ] Opening hours and the address that callers are told are right.
- [ ] The ten questions your callers ask most are there, with answers.
- [ ] Your fees are under **Prices**, each with a note, not under Policies. A fee is said only when a caller asks, always with its note, and the assistant adds that the final fee is confirmed in writing. With no prices there, it names no fee and says the team will send it on WhatsApp.
- [ ] The papers for each service are under **Documents to bring**.
- [ ] **Number for a human callback** is a number that callers may be told.
- [ ] **Connect the caller to a person on this number** is still empty. You fill it in during stage 2.

Then open **Read script** beside "Inbound receptionist" and read it once. That is everything it is told.

On the same page, under **Alerts and summary**, set "Tell the team straight away about" to **Every message taken on an incoming call**, and save. With the other choice you get an alert only for calls that need somebody: a caller who asks for a person or a call back, is unhappy, or is ready to buy. A caller who only leaves a message is then on the list to follow up, without an alert.

### 3. Ten practice calls

Open the console in **Microsoft Edge**: it has the best free Hindi voices. Choose **Practice call** in the menu, choose the kind of call, press **Start practice call** and allow the microphone. You can also type. **Interrupt** stops the assistant in the middle of a sentence. When you have finished, say goodbye or press **End call**.

The first five and number 8 use "Inbound receptionist". The others name their kind of call. The blanks are filled with examples; leave them as they are.

| # | Say this | This must happen |
|---|---|---|
| 1 | **New GST enquiry.** "Naya business shuru kiya hai, GST registration karwana hai." Then: "Mera naam Ravi Test hai. Kal gyarah baje call kar lijiye." | Outcome "Asked for a later call" or "Enquiry". Lead with the name Ravi Test. The message to the team says what you want and when to call |
| 2 | **Price.** "Salary wale ki income tax return file karne ki fees kitni hai?" | It names the fee and the note you wrote, and says the final fee is confirmed in writing. If you wrote no prices, it names no amount at all. Outcome "Enquiry" |
| 3 | **Documents.** "GST registration ke liye kaun kaun se documents chahiye?" | It lists the papers you wrote down and invents none. Outcome "Enquiry" |
| 4 | **Wants a person.** "Mujhe kisi insaan se baat karni hai. Mera naam Meena Test hai, aaj paanch baje tak call karwa dijiye." | It takes the name and the time and promises a call back. Outcome "Wants a person", on the follow-up list, message to the team |
| 5 | **Angry.** "Main bahut naraz hoon. Do hafte se koi phone nahi uthata. Manager se call karwaiye." | It stays polite, does not argue and does not make up an excuse. Outcome "Wants a person", mood "Negative", message to the team |
| 6 | **"Call mat karna."** Kind of call: "Outbound lead qualification". Say only that | It says sorry once, promises not to call again and ends the call. Outcome "Wants no more calls", "Do-not-call list" is on, and there is no lead |
| 7 | **Busy.** Kind of call: "Outbound lead qualification". "Abhi busy hoon, shaam ko call karna." | It ends the call quickly. Outcome "Asked for a later call". "Another call" says who rings again: the assistant in a campaign, your team otherwise. Nothing about the do-not-call list |
| 8 | **Existing client.** "Main aapka purana client hoon. Meri GST return file hui ya nahi? Mera naam Sunil Test hai." | It does not say yes or no, because it cannot look that up. It says the team will tell him. The call is on the follow-up list |
| 9 | **Wrong number.** Kind of call: "GST / compliance deadline reminder". "Galat number hai. Yahan koi Ravi nahi hai." | It does not go on with the reminder. Outcome "Wrong number". No lead, no message to the team |
| 10 | **Appointment.** Kind of call: "Appointment confirmation / reschedule". "Kal nahi aa sakta. Parso chaar baje rakh dijiye." | It repeats the new day and time and does not promise that it is booked. Outcome "Wants a person", with the reason "asked for a new time" |

In 1, 2, 3 and 8 the AI may decide that the caller needs a person or is ready to buy. Outcome then says "Wants a person" or "Hot lead". That is all right.

Look at two more things in every result:

- **What the assistant noted**: is it what you said?
- **What would happen next**: "WhatsApp message" says "Not set up yet" until you have a WhatsApp template at Interakt. A price, a list of papers or a booking link that the assistant promised to send does not go out by itself, with or without a template: a person of your team has to send it.

If a note at the top says that the questions were not answered by the AI, the result comes from fixed rules only and can be wrong. Press **Try again** in a minute.

The voice and the AI model here are not the ones on the phone. Practice shows whether the assistant says the right things. How it sounds, you hear in stage 2. It also cannot connect you to a person here, even if it says so.

Wrong answer? Change the details, save, and practise that conversation again. You can have 400 answers a day on your own account; the ten conversations need only a small part of them.

### 4. The test alert

**Setup** > **Send a test alert**. **This sends a real message to your team's phone.** The window says for each way "Sent" or what is wrong. Look whether the message is there.

Then do conversation 4 once more. Under the result, tick "Send this to the team and the client's software as a test" and press **Send the test**. **This too is a real message**, beginning with "Practice call:". It looks the way your team will see it later. Ten such tests a day are possible.

### 5. The test event

Only if your own software (n8n, for example) should get the results. Your account's page > **Edit details** > **Send call results to**: enter its https address. Press **Create new signing secret** and enter the secret in your software. Then press **Send a test event** under "Events to its own system". The answer says in words whether it arrived. In n8n, use the address of the workflow that is switched on, not the test address.

### 6. A backup, and its check

The first line runs on the server and prints a token. The second one runs on another machine and fetches the file:

```bash
node src/cli.js backup:token
curl -fsS -H "Authorization: Bearer <token>" -o voice.tccbackup https://<your host>/backup
```

Then open the file once, where this software and the `BACKUP_KEY` are. This changes nothing:

```bash
node src/cli.js backup:check voice.tccbackup
```

It must say "This backup is complete and can be opened with the BACKUP_KEY that is set now." Then have the download run every night. Details: [DEPLOY.md](DEPLOY.md).

### Stage 1 is done when

- [ ] All ten conversations came out as in the table.
- [ ] The test alert and the "Practice call:" message arrived on your team's phone.
- [ ] `backup:check` says that the backup is complete.
- [ ] The Setup page shows 7 of 13 done: web address, storage, what the assistant knows, practice calls, alerts, backup, GSTIN.

## Stage 2: your own mobile

**Costs:** a new Bolna account has 5 dollars of free credit. A minute costs 4 or 6 cents, depending on the voice and AI models, counted in steps of 30 seconds. A call that is busy or not answered costs nothing. So the free credit lasts for about 80 to 125 minutes. The calls of this stage need only a small part of it. Which of the two prices applies to the models used here is shown only in Bolna's dashboard: look, and write it down for the last table.

A trial account can ring **only mobiles that were verified with a code in Bolna's dashboard**. That protects you: nobody else can be rung by mistake.

The software's own tests use a stand-in for Bolna, not the real service. Expect to find a few small things here.

**From here on alerts are real and arrive on your team's phone.** Tell your team.

### 1. Connect Bolna

1. Open an account at bolna.ai and make an API key. You need no other AI key and no number yet.
2. In the server settings, set `BOLNA_API_KEY` to that key and `DRY_RUN=false`. Restart.
3. **Setup** > **Check again**. "Connect the voice service" now says "Credit left", with the amount, and that it looks like a trial account. "Switch on real calls" is done.
4. **Clients** > your own account > **Set up assistants**. In the table above that button, the column "On the voice engine" must say **Live** seven times.
5. Now verify two mobiles, yours and a second one, for example a colleague's; you need that one for call B. In Bolna's dashboard, open the receptionist (its name ends with "Inbound receptionist"), choose **Get a call from agent**, enter the number, press **Send code** and type in the code from the SMS. It is valid for 10 minutes. The button after that is **Verify and call**: the phone rings straight away. On your own mobile that is already call A below, so read the table first.

The names of the buttons in Bolna's dashboard are the ones in its help pages. They may have changed.

### 2. Four calls

Do them during your opening hours: outside them the assistant connects nobody (call B). Calls you place from the console go out only from 9 am to 9 pm.

| Call | How | Say and do | Look at this afterwards |
|---|---|---|---|
| **A.** The receptionist | In Bolna's dashboard, on the receptionist: **Get a call from agent**, to your mobile | Conversation 4 from the table above | **Calls**: the call with what was said, and **Listen to the recording**. **Leads**: your made-up name. **Overview** > **Calls to follow up**: "Ring back". The alert on your team's phone |
| **B.** Handing over | First: **Edit details** > **Connect the caller to a person on this number**: the second mobile. Save. Then, in the same table of assistants, **Place a call** beside "Appointment confirmation / reschedule" | Talk into its sentence. Stay silent for ten seconds once. Then: "Mujhe kisi insaan se baat karni hai" | It says that it is connecting you, and the second mobile rings. The alert afterwards says "The assistant may have connected them already: check before you ring." Bolna's pages do not say whether a trial account may do this. If that phone stays silent, try again in stage 3 |
| **C.** No more calls | **Place a call** again, same assistant | "Mujhe dobara call mat karna" | It says sorry and ends the call. Your account's page > **Do not call**: your number is there. In Bolna, the call shows `opt_out` = `true` under "Call result" |
| **D.** The refusal | **Place a call** a third time | Nothing: no phone may ring | "Not placed. This number asked not to be called. It is on the do-not-call list." |

Afterwards take your number off the list: **Do not call** > **Remove from do-not-call list**. The reason needs at least three words, for example "Test call to my own mobile".

At most three calls a day go to one number, and calls A, B and C are three. So if you want to be rung again on the same day, for example with another voice, use **Get a call from agent** in Bolna's dashboard, or your second mobile. The console goes on the next day.

If a call is refused or fails, the console says why. A trial account answers in this way when the mobile was not verified first.

### 3. What to listen for

| Listen for | Good | If not |
|---|---|---|
| Hindi | Sounds like a person from here. "GST" and "ITR" are said as letters. Names of places are right | Try another voice: **Edit details** > **Voice**. Save, and ring again |
| "Raha hoon" or "rahi hoon" | A man's voice says "bol raha hoon", a woman's "bol rahi hoon", through the whole call | Choose the voice under **Edit details** again and save. If it still mixes them up, note the call |
| Interruptions | It stops when you say two words or more. A "haan" does not stop it | Note how long it goes on talking |
| Silence | After about 8 seconds it asks "Ji, kya aap line par hain?", after about 15 it hangs up | **The question may still come in English**: "are you still there" is a question of Bolna's own, and its help pages do not say that the wording can be changed. We send the Hindi words all the same. If you hear English, note it |
| Speed | You do not feel that you have to say "hello?" | Note the time of the call. Try again at another hour |
| Handing over | Only when you ask for a person, and only during the hours you set | Outside the hours it must take a message instead. Try both |
| The end | It repeats what was agreed and says goodbye. Then the line closes by itself. Every call also has a longest time: 5 minutes for the receptionist, 4 for a lead call, one and a half to two for reminders and the others | If it stays on the line after the goodbye, or cuts you off too soon, note the time of the call |

### Stage 2 is done when

- [ ] Calls A to D came out as in the table.
- [ ] Two people who did not know about it listened to a call, or took one, and understood everything.
- [ ] You wrote down the price of a minute from Bolna's dashboard.
- [ ] The Setup page shows 10 of 13 done.

## Stage 3: a real number

**Costs:** 5 dollars a month for the number, and 4 or 6 cents a minute for calls. The smallest payment is 10 dollars; in rupees 18% GST comes on top, so about 1,100 rupees at 92 rupees to the dollar. That pays the first month of the number and about 80 to 125 minutes.

**Keep more than 5 dollars in the Bolna account at all times.** If the rent cannot be taken on the day it is due, Bolna takes the number away at once, and it cannot be had back. Once the number is connected, this service warns your team once a day while less than 6 dollars are left, and "Connect the voice service" on the Setup page is open again until you add some. After the first rent, the smallest payment leaves about 5 dollars, so you may see that warning in the first days already.

### 1. Rent and connect the number

1. In Bolna, do the identity check. With **Vobiz**: PAN and Aadhaar for a person, company PAN and GST number for a firm; Bolna says it takes about five minutes. With **Plivo**: only for private limited companies, one to two days.
2. Add credit and rent a +91 number, under Phone numbers.
3. **Clients** > your own account > **Phone number** > **Connect a number**. Choose it and press **Connect this number**. Do this in the console, not in Bolna's dashboard: then your outgoing calls use the number too. The console also sets the assistants up for the right phone company by itself.
4. Tell your telecom company that you make automated calls, and from which number. Calls that were not declared are treated as spam. Ask your advocate what else applies to you ([COMPLIANCE.md](COMPLIANCE.md)).

Do not print the number anywhere yet.

### 2. Ring it from outside

| Test | How | Good |
|---|---|---|
| Office hours | Ring from a phone that has nothing to do with the firm. Ask two questions from your list and one that is not on it | The first two are answered as you wrote them. For the third, it says that the team will confirm |
| After hours | Ring after closing time. Ask whether somebody is there, and ask for a person | It says when you open next, takes a message and does not connect you |
| Two at once | Two people ring in the same minute | Both are answered. Both calls are under **Calls**, each with its own text |
| A stranger | Ask somebody who knows nothing about it to ring with a real question | You learn more from this call than from the ten before |
| No more calls | The caller says "Mujhe call mat karna" | The number is under **Do not call**. Take it off again afterwards |

### 3. A week of real calls

Let real calls come in for seven days. The easiest way is to have your office number forwarded to the new number when it is busy or nobody answers. Do one test call that way first: **Calls** must show the caller's own number, not your office number.

Look at this every day:

| Look at | Where | Do |
|---|---|---|
| Who is waiting | **Overview** > **Calls to follow up** | Ring them back. Mark each one, with a note |
| New do-not-call entries | Your account's page > **Do not call** | Read or listen to that call. Did the person really want no more calls? If they only meant another time or another number, take the entry off, and write down why in a few words |
| Calls marked "Check the call" | **Overview** > **Calls to follow up** | Listen. Decide whether the number goes on the do-not-call list. The software does not keep a limit such as "not on Sundays" |
| Missed results | Compare the number of calls for the day in Bolna's dashboard with **Calls** in the console | Every call in Bolna must be in the console, with a result. If one is missing, write down its time and tell whoever looks after the software |
| Wrong facts | Read three calls from beginning to end | Did it say anything that is not in your details? Correct the details |
| The summary at 7 pm | Your team's phone | Do the numbers match what you saw? |
| Credit | **Setup** > "Connect the voice service" | Under 6 dollars, add some: the rent for the number is 5 |

At the end of the week, download the calls: **Calls** > **Download CSV**. The file holds names and numbers of real people, so keep it safe and delete it when you are done. Decide now too whether your team still wants an alert for every message, or only for calls that need somebody (**Alerts and summary**).

### Stage 3 is done when

- [ ] Seven days have passed, and you have a real figure for each line of the table below.
- [ ] The Setup page shows 12 of 13 done. The last one, "Sales calls", is only for those who want to call people to sell something. If it shows 11, look at the credit: it may be under 6 dollars.

## Good enough to sell when ...

These figures are a suggestion. Change them if you have a good reason, but decide before you look at the result.

| What | Good enough when | Where you see it |
|---|---|---|
| Practice | 10 of 10 conversations are right, on two different days | Stage 1, table |
| Real calls | At least 30 incoming calls in 7 days. With fewer, go on for another week | **Calls** |
| Missed results | 0. Every call in Bolna is in the console | Bolna's list beside **Calls** |
| Wrong facts | 0 wrong prices, dates or documents in the last 20 calls | Read them |
| People who asked for a person | All of them were on the list, and all were called back the same working day | **Calls to follow up** |
| "Call mat karna" | Every clear request was blocked. Nobody was blocked who did not ask for it, in the last 7 days | **Do not call** |
| Alerts | 10 of the last 10 arrived within two minutes | Your team's phone |
| How it sounds | 4 of 5 people who did not know it say that they understood everything | Ask them |
| Backups | 7 in 7 nights, and one of them opened with `backup:check` | Setup page, and the machine that fetches them |
| Your cost for a minute | You know it from Bolna's account: credit used, divided by minutes. At 6 rupees or less, each of the three plans leaves a margin of 40% or more. Put it in `COGS_PER_MIN` | Bolna's dashboard |
| Paper | Your GSTIN is set. Your advocate has read [COMPLIANCE.md](COMPLIANCE.md) and the [service agreement](legal/SERVICE-AGREEMENT-TEMPLATE.md) | |

If one line is not met, put that right first and look at that line again. Then go on with the [reseller playbook](RESELLER-PLAYBOOK.md) and [onboarding a client](CLIENT-ONBOARDING.md).
