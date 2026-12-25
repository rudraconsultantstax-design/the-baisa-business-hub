# How the assistant sounds, and why it is set up this way

For whoever runs the platform. Version 3 changed the voice, the listening and every script. This page says what was wrong before, what was changed, what was measured, and how to try something yourself.

## What was wrong

On calls with version 2 people had to ask twice, waited, and hung up. Three things caused it:

1. **The listening took a breath for the end of a sentence.** One sentence of a caller arrived in pieces, and every piece threw away the answer that was being made.
2. **The voice waited for the whole reply to be written** before it said the first word.
3. **The script was a form.** It asked for a name and a WhatsApp number before it had helped, and read lists out.

## What it is now

| | Before | Now |
| --- | --- | --- |
| Listening | `saaras:v4` (Sarvam) | `syl` (Bolna), which waits for a real pause of half a second; `saaras:v4` takes over if it fails |
| Speaking | `bulbul:v3`, Priya | `sonic-3.6` (Cartesia), Kavita or Sagar; a Sarvam voice takes over if it fails |
| Thinking | `gpt-5.4-mini` | the same; a newer model was tried and left out (below) |
| The voice begins | when 200 characters are there | when 80 are there |
| Wait after the caller's sentence | 400 ms more | 100 ms more |
| Opening line | about 10 seconds | about 7 seconds |
| Script | a list of things to collect | answer first, one question, an easy next step, then the name |

An assistant that speaks only English has the same set-up. A caller who spoke only English to the Hindi assistant was understood too, and got English answers.

## What was measured

Measured on 25 December 2026 on real phone calls to an Indian number. A test assistant played the customer: GST number, what does it cost, somebody else does it for 500, which papers. The waits are taken from the recordings, from the end of the caller's sentence to the first sound of the answer.

| | Version 2 | New listening and voice | With the new script as well |
| --- | --- | --- | --- |
| Middle wait | 2.1 s | 1.1 s | 1.1 s |
| Longest wait | 4.4 s | 1.5 s | 1.1 s |
| Sentences of the caller left without an answer | 4 | 0 | 0 |
| Got to a name and a time for the call back | name only | no | both |

**Which AI model.** `gpt-5.4-mini` and the newer `gpt-5.6-luna` cost the same per minute. Both took the same callers with the same script: somebody worried about a tax notice, a shopkeeper who finds the fee too high, somebody who wants no more calls, and an English speaker.

| | `gpt-5.4-mini` | `gpt-5.6-luna` |
| --- | --- | --- |
| Middle wait on the calls | 0.8 to 0.9 s | 1.0 to 1.1 s |
| Words in a reply, on average | 12 to 17 | 17 to 28 |
| Hung up by itself after the goodbye | on every call | on every call with the last script, before that on few |

On other test calls of the same day `gpt-5.6-luna` said one line in Kannada and one Russian word in the middle of Hindi, and once it said "FUNCTION_CALL" aloud instead of hanging up. A caller hears such a thing once and does not ring again. So the shorter and quicker one is the standard. Neither model lets you turn the chance out of its answers: Bolna accepts one setting only for this family.

Most mistakes that looked like the model's were the script's. Look there before you change the model:

- A sentence given in Hindi only was said to English callers too. Every ready sentence now stands in both languages (`<<Hindi|English>>` in a trade's own text).
- "Reply in English to an English sentence" was not enough. The rule now goes by the letters: the listener writes Hindi in Devanagari and English in Latin letters.
- "Say goodbye and hang up" left the line open, because the hanging up has to come first.
- "Answer their question, then ask yours" made it ask the same thing in every reply. A shopkeeper was asked four times what they sell, and never when to ring them back.
- A rule in the middle of the script is easily lost. The ones that matter most stand at its end, each with a right and a wrong example.

These are single calls with a machine as the caller, so take them as a direction and not as an average. Real callers speak over each other, from the street, and with other accents. Listen to the first twenty real calls.

## How a script is built

`src/verticals/talk.js` holds what every assistant shares: **HOW YOU TALK**, **HOW YOU WIN THE CALLER**, and what to say **WHEN THEY HESITATE**. `src/verticals/trades/` holds what each trade adds, one file for each: what people ring about, the one question that shows the assistant knows the work, and the next step to offer.

- Service calls (a reminder, a confirmation, feedback) get HOW YOU TALK and **IF THE CALL GOES ANOTHER WAY**: somebody is busy, upset, or does not want it any more. They never sell.
- The assistant never asks for the caller's phone number. The team sees it.
- It never invents hurry, never offers a discount and never speaks badly of anybody else.
- It hangs up by itself: when the caller says goodbye it calls Bolna's function for that first, and says its own goodbye while the line is being closed.
- Before it answers a question about the business it looks for the answer in the facts. What is not there, "the team will tell you".
- It asks nothing twice. A question that was passed over is left to the team, and the assistant offers the next step.
- **HOW YOUR REPLY ENDS** stands near the end of the script, as pairs of what is said and what follows, because the small model on the phone keeps to that and forgets rules from the middle. It leads from the question about the case to a time, and from the time to the name.
- "I will think about it" gets one easy offer, the fee and the list on WhatsApp, and then no more pushing.
- It answers in the language of the last sentence, English or Hindi.
- Calls about health, a bill or a loan first ask who has picked up, and tell nobody else why they ring.
- It says that it is an AI and that the call may be recorded in its first line. That cannot be switched off.

When you change a sentence, change one at a time and try the same calls again before and after. Every example is copied word for word on real calls, so write none that is not true for every client of that trade.

The client's own facts matter most. Short answers, the price with the one thing that decides it, and what is free or put right for free: that is what the assistant wins a caller with. Prices, papers and questions are under **What it knows** in the portal.

## Choosing a voice

Choose it for each client under **Edit details** > **Voice**. Listen on an ordinary phone, not on a computer: the phone line narrows the sound. The voices of ElevenLabs (`eleven_v4_turbo`) can be used by setting `BOLNA_VOICE_MODEL` and `BOLNA_VOICE_ID`; Bolna charges them by use and not at its fixed price per minute.

## What a minute costs

Read on 25 December 2026 from Bolna's price pages; look at your own account before you count on it (**Settings** > **Organisation** > **Account information** > **Pricing information**).

| | Per minute |
| --- | --- |
| With `syl` as the listener, the first 500 minutes of an account | nothing |
| "Standard", which the present set-up was charged | 6 US cents |
| "Value", when listening, thinking and speaking are all on the cheaper list | 4 US cents |

The phone line on a number rented from Bolna is included. Every started half minute counts in full; a call that nobody picks up is free. A length of prompt or a longer answer costs nothing extra by itself, only the seconds do.

What helps, best first:

1. **End within the half minute.** A reminder of 29 seconds costs half as much as one of 31.
2. **Keep the good voice while it is free.** One dearer part puts the whole call on the dearer price, so changing the voice alone may save nothing.
3. When the free minutes are over, try the cheaper list on ten calls of your own and compare how many people stay on the line. 2 cents saved are lost with the first customer who hangs up.
4. Buy bigger: Bolna gives extra minutes on larger payments.
5. **Do not bring keys of your own for one part only.** The whole call is then charged by use.

## When something sounds wrong

| You hear | Change |
| --- | --- |
| It answers before the caller has finished | `silence_duration_ms` in `src/engines/bolna.js`, up to 700 |
| Noise in the shop interrupts it | `vad_threshold`, up to 0.6 |
| It does not hear a soft "haan" | `vad_threshold`, down to 0.45 |
| It says a short form wrongly | the list `SAY` in the same file |
| It says something about the business that is wrong | the facts of that client |

Then choose **Update assistants**. To go back to the voice of version 2, set `BOLNA_TRANSCRIBER_MODEL=saaras:v4` and `BOLNA_VOICE_MODEL=bulbul:v3` and update the assistants.
