import type { AppLocale } from "./locale";

export type BotMessageKey =
  | "firstTimeWelcome"
  | "registerAskName"
  | "welcomeTitle"
  | "chooseAgain"
  | "emptyCatalog"
  | "askMoreOrDone"
  | "searchResults"
  | "searchNoResults"
  | "searchAllBack"
  | "emptyCart"
  | "askAddress"
  | "paid"
  | "support"
  | "fallback"
  | "payHint"
  | "upfrontPaymentHint"
  | "pauseHint"
  | "basketEditHint"
  | "chooseMonthlyDay"
  | "mySubscriptions"
  | "noOrdersYet"
  | "noSubscriptions"
  | "nameTooShort"
  | "basketUpdated"
  | "subscriptionPaused"
  | "subscriptionCancelled"
  | "noActiveSubscription"
  | "cannotEditBasket"
  | "editBasketHeader"
  | "membershipEnrolled"
  | "languagePrompt"
  | "languageChanged"
  | "groupShop"
  | "groupMembership"
  | "groupAccount"
  | "menuRestaurant"
  | "menuGroceryNow"
  | "menuGroceryMembership"
  | "menuMyOrders"
  | "menuHelp"
  | "menuLanguage"
  | "groceryOnDemandHeader"
  | "membershipChoosePlan"
  | "membershipChooseDayWeekly"
  | "membershipChooseDayMonthly"
  | "membershipChooseDayRecurring"
  | "membershipBasketHint"
  | "membershipBasketTooSmall"
  | "membershipNoPlans"
  | "orderOnDemand"
  | "orderSubscription"
  | "orderReceived"
  | "payInstructions"
  | "payQrCaption"
  | "payNoQr"
  | "payPushSent"
  | "payPushWaiting"
  | "payPushFailed"
  | "awaitingPayment"
  | "paymentReferencePrompt"
  | "paymentReferenceInvalid"
  | "paymentRefRejected"
  | "itemAdded"
  | "membershipReady"
  | "backHint"
  | "backHome"
  | "cartEmptyHint"
  | "addressHint"
  | "extraDetailsHint"
  | "menuGrocery"
  | "groceryHubTitle"
  | "restaurantHubTitle"
  | "restaurantAllWindowsClosed"
  | "restaurantSlotClosed"
  | "restaurantChooseSlot"
  | "restaurantSpecialOrderOption"
  | "restaurantSpecialOrderIntro"
  | "restaurantSpecialOrderAskDish"
  | "restaurantSpecialOrderAskRequirements"
  | "restaurantSpecialOrderAskTime"
  | "restaurantSpecialOrderAskAddress"
  | "restaurantSpecialOrderTimeInvalid"
  | "restaurantSpecialOrderCreated"
  | "restaurantSpecialOrderFailed"
  | "restaurantMembershipChooseSlots"
  | "restaurantMembershipAddressHint"
  | "restaurantMembershipEnrolled"
  | "restaurantMembershipActive"
  | "restaurantMembershipNone"
  | "restaurantMembershipStatus"
  | "restaurantMembershipManageMenu"
  | "restaurantMembershipPausedBot"
  | "restaurantMembershipLeft"
  | "restaurantMembershipFailed"
  | "groceryHubOnDemand"
  | "groceryHubSubscribe"
  | "groceryHubMySub"
  | "groceryHubPendingPay"
  | "groceryManageTitle"
  | "groceryManageEdit"
  | "groceryManagePause"
  | "groceryManageShop"
  | "groceryManagePay"
  | "groceryManageResumePay"
  | "groceryManageCancel"
  | "grocerySubscribeTitle"
  | "grocerySubscribePackage"
  | "grocerySubscribeCustom"
  | "groceryChoosePackage"
  | "groceryBuyOnceHint"
  | "groceryBuyOnceLink"
  | "groceryNoPackages"
  | "groceryHasSubActive"
  | "groceryPackageEnrolled"
  | "subscriptionPendingPay"
  | "errorGeneric"
  | "payChoosePhone"
  | "payAskPhone"
  | "payPhoneInvalid"
  | "lidAskPhone"
  | "lidPhoneInvalid"
  | "lidPhoneLinked"
  | "paymentCancelled";

const EN: Record<BotMessageKey, string> = {
  firstTimeWelcome:
    "👋 Welcome to *Monana*!\n\nFirst time here? Reply with your *full name* to register (e.g. Eric Kimaro).",
  registerAskName: "📝 Enter your *full name*:",
  welcomeTitle: "👋 Welcome to *Monana*!",
  chooseAgain: "Reply with a number, or type *menu* to see options.",
  emptyCatalog: "Sorry, nothing is available right now.",
  askMoreOrDone: "Reply with an item *number* to add it.\nType a *name* to search. 🔎\nType *done* when finished. ✅",
  searchResults:
    '🔎 {n} result(s) for "{q}" — reply with a *number* to add, or *zote* for the full list.',
  searchNoResults:
    '🔎 Nothing matching "{q}".\nType another *name* to search, a *number* to add, or *zote* to see everything.',
  searchAllBack: "📋 Full list again — reply with a *number* to add.",
  emptyCart: "Your cart is empty. Add an item first.",
  askAddress: "📍 Where should we deliver?\nSend your address (area / street).",
  paid: "🎉 Thank you! We got your payment.\nWe'll confirm shortly and update you. ✅",
  support:
    "📞 *Help*\n💳 How to pay: place your order, then approve the mobile-money request we send to your phone (enter your PIN). If the request doesn't arrive, I'll give you manual payment instructions (account name: LOCKWOOD).\nType *menu* to go back.",
  fallback: "Type *Hi* to start. 👋",
  payHint: "After paying, send your M-Pesa reference: *paid CODE* ✅",
  upfrontPaymentHint: "💳 Pay now to activate your membership.",
  pauseHint: "Pause: type *pause 1* (1 week) or *pause 2*.",
  basketEditHint: "Edit basket: type *edit* before the cutoff.",
  chooseMonthlyDay: "Enter delivery day of the month (1–28, e.g. *1* or *15*):",
  mySubscriptions: "📦 *Your subscriptions:*",
  noOrdersYet: "No orders or subscriptions yet.",
  noSubscriptions: "No subscriptions to pause or edit.",
  nameTooShort: "Name is too short. Enter your full name:",
  basketUpdated: "✅ Your upcoming delivery basket was updated!",
  subscriptionPaused: "✅ Subscription paused for {weeks} week(s). It will resume automatically.",
  subscriptionCancelled: "✅ Subscription cancelled. You can enroll again anytime from the Grocery menu.",
  noActiveSubscription: "You have no active subscription to manage.",
  cannotEditBasket: "⏰ Basket edit window closed. Cutoff: {cutoff}",
  editBasketHeader: "✏️ *Edit basket* — next delivery: {date}",
  membershipEnrolled: "✅ *Membership active!*\nPlan: *{plan}*\nSchedule: {schedule}",
  languagePrompt: "🌐 *Language / Lugha*\n1 English\n2 Kiswahili",
  languageChanged: "✅ Language set to *{language}*.",
  groupShop: "🛍 SHOP",
  groupMembership: "📦 MEMBERSHIP",
  groupAccount: "👤 ACCOUNT",
  menuRestaurant: "Restaurant — Order meals",
  menuGroceryNow: "Grocery — Shop now",
  menuGroceryMembership: "Join — Save 5%",
  menuMyOrders: "My Orders",
  menuHelp: "Help",
  menuLanguage: "Language",
  groceryOnDemandHeader: "Shop now — pick items, then type *done*",
  membershipChoosePlan:
    "📦 *Choose your plan:*\n\n1️⃣ Weekly — save 3%\n2️⃣ Monthly — save 5%\n\nReply *1* or *2*.",
  membershipChooseDayWeekly:
    "📅 *Delivery day this week?* (Wednesday or Saturday only)\nReply after you see the slot list.",
  membershipChooseDayMonthly:
    "📅 *Which day each month?*\nSend a number from *1* to *28* (e.g. 1 or 15).",
  membershipChooseDayRecurring:
    "📅 *Which day every week?*\n\n1 Wednesday (Jumatano)\n2 Saturday (Jumamosi)\n\nReply with a number.",
  membershipBasketHint:
    "🛒 Pick at least *12 different products* for membership (discount).\nReply with item *numbers*, then type *done*. ✅\n\nFewer items? Type *buy* for a one-time order instead.",
  membershipBasketTooSmall:
    "❌ Membership needs at least *12 different products* in your basket (you have {n}).\n\nShop *on-demand* instead — type *buy* or *menu*.",
  membershipNoPlans: "Membership is not available right now.",
  orderOnDemand: "On-demand",
  orderSubscription: "Subscription",
  orderReceived: "✅ *Order received!*",
  payInstructions:
    "🧾 Order {ref}\n💰 To pay: *{amount}*\n\n📲 *How to pay (Lipa Namba):*\n1. Open M-Pesa / Tigo / Airtel / Halopesa\n2. Lipa Namba: *{lipa}*  ({name})\n3. Enter amount: *{amount}*\n\n✅ *After paying, send your M-Pesa reference:*\n👉 *paid ABC123XYZ*",
  payQrCaption:
    "📷 Or scan this QR to pay *{amount}*.\n\n✅ *After paying, send your M-Pesa reference:*\n👉 *paid ABC123XYZ*",
  payNoQr:
    "✅ *After paying, send your M-Pesa reference:*\n👉 *paid ABC123XYZ* (paste the code from your SMS)",
  payPushSent:
    "📲 *Payment request sent*\n💰 Amount: *{amount}*\n📱 To: *{phone}*\n\n✅ Check your phone — enter your mobile-money PIN to approve.\nI'll update you here automatically once it's done.",
  payPushWaiting:
    "⏳ Still waiting for you to approve on your phone…\nOpen the USSD prompt and enter your PIN.\n\nType *status* to check again.",
  payPushFailed:
    "❌ The payment was not completed.\nNo money was deducted. Type *lipa* to get a new payment request.",
  awaitingPayment:
    "💳 Still waiting for your payment.\n\n" +
    "✅ Reply with your M-Pesa reference, e.g. *paid QFG7H2K9*\n" +
    "Or paste the code from your M-Pesa SMS.",
  paymentReferencePrompt:
    "📝 *Send your M-Pesa reference*\n\n" +
    "Paste the confirmation code from your M-Pesa SMS, or type:\n" +
    "👉 *paid YOUR_CODE_HERE*",
  paymentReferenceInvalid:
    "❌ I need your M-Pesa reference code.\n\n" +
    "Paste the code from your SMS (e.g. *QFG7H2K9*), or type *paid QFG7H2K9*",
  paymentRefRejected:
    "That payment reference could not be accepted. Check the code and try again.",
  itemAdded: "✅ Added: {item}",
  membershipReady: "✅ *Membership ready!*\nPlan: *{plan}*\n📅 {schedule}",
  backHint: "↩️ _Type *0* to go back_",
  backHome: "🏠 Back to the main menu.",
  cartEmptyHint: "🛒 Your cart is empty — pick an item number first.",
  addressHint: "📍 Send your delivery address (area / street).\n↩️ _Type *0* to cancel_",
  extraDetailsHint:
    "💬 *Extra details* (required)\nGate, house color, door name, floor…\n↩️ _Type *0* to change address_",
  menuGrocery: "Grocery",
  groceryHubTitle:
    "🛒 *Grocery*\nWhat would you like?\n\n1️⃣ Shop now (one-time order)\n2️⃣ Subscribe (weekly / monthly delivery)",
  restaurantHubTitle:
    "🍲 *Restaurant*\n\n1️⃣ Order now\n2️⃣ Join membership (meal reminders on WhatsApp)\n3️⃣ My membership\n4️⃣ Special Orders (request a quote)",
  restaurantSpecialOrderOption: "4️⃣ Special Orders (request a quote)",
  restaurantAllWindowsClosed:
    "⛔ *All order windows are closed right now.*\n\n🕒 Current time (EAT): *{time}*\n\n*Schedule:*\n{schedule}\n\n✅ Next window: *{nextLabel}* opens at *{nextTime}*\n🕒 Order during: {nextWindow} ({nextDelivers})\n\n{specialHint}",
  restaurantSlotClosed:
    "⛔ *{label}* — ordering is closed.\n\n🕒 Order window: {orderWindow} ({deliversFor})\n\n✅ Opens again at *{opensAt}*",
  restaurantChooseSlot: "👉 Reply with a slot number.\n{slots}",
  restaurantSpecialOrderIntro:
    "📝 *Special Orders* lets you request a custom dish not on today's menu. We will send a price, then you pay before cooking starts.",
  restaurantSpecialOrderAskDish:
    "🍲 Send the dish name you want (e.g. Coconut fish, Ndizi nyama).",
  restaurantSpecialOrderAskRequirements:
    "💬 Any special requirements? (no garlic, less oil, allergy notes)\nType *-* to skip.",
  restaurantSpecialOrderAskTime:
    "🕒 When should we deliver?\nSend in this format: *YYYY-MM-DD HH:MM* (EAT), e.g. *2026-08-11 19:30*",
  restaurantSpecialOrderAskAddress:
    "📍 Delivery address (optional).\nType *-* to skip.",
  restaurantSpecialOrderTimeInvalid:
    "❌ Time format not valid. Use: *YYYY-MM-DD HH:MM* (EAT), e.g. *2026-08-11 19:30*",
  restaurantSpecialOrderCreated:
    "✅ Special Order request received.\nStatus: *Awaiting price*.\nWe'll send your quote on WhatsApp once ready.",
  restaurantSpecialOrderFailed:
    "❌ Could not submit Special Order right now. Please try again in a moment.",
  restaurantMembershipChooseSlots:
    "🎫 *Restaurant membership*\nPick your meal times (one, two, or all three).\nReply with numbers, e.g. `1` or `1 3`:\n\n1. 🌅 Breakfast\n2. ☀️ Lunch\n3. 🌙 Dinner",
  restaurantMembershipAddressHint:
    "📍 Send your delivery address (optional).\n↩️ Type *-* to skip",
  restaurantMembershipEnrolled:
    "✅ *Membership active!*\nYou'll get WhatsApp reminders when these windows open:\n*{slots}*",
  restaurantMembershipActive: "You already have restaurant membership for: *{slots}*",
  restaurantMembershipNone: "You don't have restaurant membership yet. Choose *2* from the restaurant menu to join.",
  restaurantMembershipStatus: "🎫 *Your membership*\nStatus: *{status}*\nMeals: *{slots}*",
  restaurantMembershipManageMenu:
    "1. Pause 1 week\n2. Leave membership\n3. Order food now",
  restaurantMembershipPausedBot: "✅ Membership paused for 1 week. Reminders resume automatically.",
  restaurantMembershipLeft: "✅ You left restaurant membership. You can join again from the restaurant menu.",
  restaurantMembershipFailed: "Could not complete membership. Try again or contact support.",
  groceryHubOnDemand: "Shop now",
  groceryHubSubscribe: "Subscribe",
  groceryHubMySub: "My subscription",
  groceryHubPendingPay: "⏳ You have a subscription waiting for payment.",
  groceryManageTitle: "📦 *Your subscription:*\n*{name}* — {status}\n{schedule}",
  groceryManageEdit: "Edit basket",
  groceryManagePause: "Pause 1 week",
  groceryManageShop: "Shop more (one-time)",
  groceryManagePay: "Pay now",
  groceryManageResumePay: "Get payment link",
  groceryManageCancel: "Cancel subscription",
  grocerySubscribeTitle:
    "📦 *Subscribe*\n\n1️⃣ Pick a ready-made package\n2️⃣ Build your own basket (save up to 5%)",
  grocerySubscribePackage: "Ready package",
  grocerySubscribeCustom: "Build my basket",
  groceryChoosePackage: "📦 *Pick a package:*\nReply with the package *number*.",
  groceryBuyOnceHint:
    "💡 Want it once without subscribing? Reply *b1*, *b2*… to open the one-off checkout on the web.",
  groceryBuyOnceLink:
    "🛒 *Buy *{name}* once*\nNo subscription needed — pick your delivery day and pay on the web:\n{url}",
  groceryNoPackages: "No packages available right now. Try *Build my basket* instead.",
  groceryHasSubActive: "You already have an active subscription. See options below.",
  groceryPackageEnrolled: "✅ *Subscribed!*\nPackage: *{name}*\n📅 {schedule}",
  subscriptionPendingPay:
    "💳 Complete payment to activate your subscription. Send *paid YOUR_M-PESA_CODE* after paying.",
  errorGeneric: "⚠️ Sorry, something went wrong on our side. Please try again.",
  payChoosePhone:
    "📱 *Which number do you want to pay with?*\n\n" +
    "1️⃣ This number ({phone})\n" +
    "2️⃣ Another number\n\n" +
    "Reply *1* or *2* — or just send the number, e.g. *0712 345 678*.\n" +
    "↩️ _Type *0* or *menu* to stop the payment and go back_",
  payAskPhone:
    "📱 Send the number you will pay with (e.g. *0712 345 678* or *255712345678*).\n" +
    "↩️ _Type *0* or *menu* to stop the payment and go back_",
  payPhoneInvalid:
    "❌ That phone number is not valid.\nSend a Tanzanian number, e.g. *0712 345 678* or *255712345678*.",
  lidAskPhone:
    "👋 Welcome to *Monana*!\n" +
    "WhatsApp now hides phone numbers in chats, so please send your phone number " +
    "(e.g. *0712 345 678*) so we can verify who you are and get you started. Thanks!",
  lidPhoneInvalid:
    "❌ That phone number is not valid.\nSend a Tanzanian number, e.g. *0712 345 678* or *255712345678*.",
  lidPhoneLinked:
    "✅ Thanks! Your number *{phone}* is verified — welcome to Monana. 💚\n" +
    "Type *menu* to see all services.",
  paymentCancelled:
    "✅ Payment stopped. Your order is saved — type *lipa* to pay later, or *menu* to keep browsing.",
};

const SW: Record<BotMessageKey, string> = {
  firstTimeWelcome:
    "👋 Karibu *Monana*!\n\nMara ya kwanza? Andika *jina lako* kamili kujisajili (mf. Eric Kimaro).",
  registerAskName: "📝 Andika *jina lako* kamili:",
  welcomeTitle: "👋 Karibu *Monana*!",
  chooseAgain: "Andika namba, au *menu* kuona chaguo.",
  emptyCatalog: "Samahani, hakuna bidhaa kwa sasa.",
  askMoreOrDone: "Andika *namba* ya bidhaa kuiweka kikapuni.\nAndika *jina* kutafuta. 🔎\nUkimaliza, andika *maliza* ✅",
  searchResults: '🔎 Matokeo {n} ya "{q}" — jibu *namba* kuongeza, au *zote* kuona orodha kamili.',
  searchNoResults:
    '🔎 Hakuna kibando na "{q}".\nAndika *jina* lingine kutafuta, *namba* kuongeza, au *zote* kuona vyote.',
  searchAllBack: "📋 Orodha kamili tena — jibu *namba* kuongeza.",
  emptyCart: "Kikapu ni tupu. Chagua bidhaa kwanza.",
  askAddress: "📍 Tunakuletea wapi?\nTuma anwani yako (eneo / mtaa).",
  paid: "🎉 Asante! Tumepokea malipo yako.\nTutathibitisha na kukujulisha hivi punde. ✅",
  support:
    "📞 *Msaada*\n💳 Jinsi ya kulipa: weka oda, kisha idhinisha ombi la malipo litakalotumwa kwenye simu yako (ingiza PIN yako). Kama ombi halifiki, nitakupa maelekezo ya kulipa kwa njia nyingine (jina la akaunti: LOCKWOOD).\nAndika *menyu* kurudi.",
  fallback: "Andika *Hi* kuanza. 👋",
  payHint: "Ukishalipa, tuma reference ya M-Pesa: *nimelipa NAMBA* ✅",
  upfrontPaymentHint: "💳 Lipa sasa ili uanachama uanze.",
  pauseHint: "Sitisha: andika *sitisha 1* (wiki 1) au *sitisha 2*.",
  basketEditHint: "Badilisha kikapu: andika *hariri* kabla ya muda kufika.",
  chooseMonthlyDay: "Andika siku ya mwezi ya utoaji (1–28, mf. *1* au *15*):",
  mySubscriptions: "📦 *Usajili wako:*",
  noOrdersYet: "Huna oda wala usajili bado.",
  noSubscriptions: "Huna usajili unaoweza kusimamia.",
  nameTooShort: "Jina ni fupi sana. Andika jina lako kamili:",
  basketUpdated: "✅ Kikapu cha utoaji ujao kimesasishwa!",
  subscriptionPaused: "✅ Usajili umesitishwa kwa wiki {weeks}. Utarejeshwa kiotomatiki.",
  subscriptionCancelled: "✅ Usajili umefutwa. Unaweza kujiunga tena wakati wowote kutoka menyu ya Grocery.",
  noActiveSubscription: "Huna usajili unaoweza kusimamia.",
  cannotEditBasket: "⏰ Muda wa kubadilisha kikapu umepita. Cutoff: {cutoff}",
  editBasketHeader: "✏️ *Hariri kikapu* — utoaji: {date}",
  membershipEnrolled: "✅ *Uanachama umefanikiwa!*\nMpango: *{plan}*\nRatiba: {schedule}",
  languagePrompt: "🌐 *Language / Lugha*\n1 English\n2 Kiswahili",
  languageChanged: "✅ Lugha imewekwa *{language}*.",
  groupShop: "🛍 UNUNUA",
  groupMembership: "📦 UANACHAMA",
  groupAccount: "👤 AKAUNTI",
  menuRestaurant: "Restaurant — Agiza chakula",
  menuGroceryNow: "Grocery — Nunua sasa",
  menuGroceryMembership: "Jiunge — Okoa 5%",
  menuMyOrders: "Oda Zangu",
  menuHelp: "Msaada",
  menuLanguage: "Lugha",
  groceryOnDemandHeader: "Nunua sasa — chagua bidhaa, kisha andika *maliza*",
  membershipChoosePlan:
    "📦 *Chagua mpango:*\n\n1️⃣ Kila wiki — okoa 3%\n2️⃣ Kila mwezi — okoa 5%\n\nAndika *1* au *2*.",
  membershipChooseDayWeekly:
    "📅 *Siku ya kupokea mzigo wiki hii?* (Jumatano au Jumamosi pekee)\nSubiri orodha ya siku.",
  membershipChooseDayMonthly:
    "📅 *Tarehe gani kila mwezi?*\nAndika namba kuanzia *1* hadi *28* (mf. 1 au 15).",
  membershipChooseDayRecurring:
    "📅 *Siku gani kila wiki?*\n\n1 Jumatano\n2 Jumamosi\n\nAndika namba.",
  membershipBasketHint:
    "🛒 Chagua angalau *bidhaa 12 tofauti* kwa uanachama (punguzo).\nAndika *namba* za bidhaa, kisha *maliza*. ✅\n\nVitu vichache? Andika *nunua* kwa oda ya kawaida.",
  membershipBasketTooSmall:
    "❌ Uanachama unahitaji angalau *bidhaa 12 tofauti* (una {n}).\n\nNunua *kwa oda ya kawaida* — andika *nunua* au *menyu*.",
  membershipNoPlans: "Uanachama haupatikani kwa sasa.",
  orderOnDemand: "Papo kwa papo",
  orderSubscription: "Usajili",
  orderReceived: "✅ *Oda imepokelewa!*",
  payInstructions:
    "🧾 Oda {ref}\n💰 Kulipa: *{amount}*\n\n📲 *Jinsi ya kulipa (Lipa Namba):*\n1. Fungua M-Pesa / Tigo / Airtel / Halopesa\n2. Lipa Namba: *{lipa}*  ({name})\n3. Weka kiasi: *{amount}*\n\n✅ *Ukimaliza kulipa, tuma reference ya M-Pesa:*\n👉 *nimelipa ABC123XYZ*",
  payQrCaption:
    "📷 Au skani QR hii kulipa *{amount}*.\n\n✅ *Ukimaliza kulipa, tuma reference ya M-Pesa:*\n👉 *nimelipa ABC123XYZ*",
  payNoQr:
    "✅ *Ukimaliza kulipa, tuma reference ya M-Pesa:*\n👉 *nimelipa ABC123XYZ* (bandika namba kutoka SMS)",
  payPushSent:
    "📲 *Ombi la malipo limetumwa*\n💰 Kiasi: *{amount}*\n📱 Kwenye: *{phone}*\n\n✅ Angalia simu yako — ingiza PIN ya mobile money kuthibitisha.\nNitakujulisha hapa mara moja ikikamilika.",
  payPushWaiting:
    "⏳ Bado nasubiri uthibitisho kwenye simu yako…\nFungua ujumbe wa USSD na ingiza PIN yako.\n\nAndika *status* kuangalia tena.",
  payPushFailed:
    "❌ Malipo hayakukamilika.\nHakuna kiasi kilichokatwa. Andika *lipa* kupata ombi jipya la malipo.",
  awaitingPayment:
    "💳 Bado nasubiri malipo yako.\n\n" +
    "✅ Jibu na reference ya M-Pesa, mf. *nimelipa QFG7H2K9*\n" +
    "Au bandika namba iliyotoka kwenye SMS ya M-Pesa.",
  paymentReferencePrompt:
    "📝 *Tuma reference ya M-Pesa*\n\n" +
    "Bandika namba iliyotoka kwenye SMS ya M-Pesa, au andika:\n" +
    "👉 *nimelipa NAMBA_YAKO*",
  paymentReferenceInvalid:
    "❌ Nahitaji namba ya reference ya M-Pesa.\n\n" +
    "Bandika namba kutoka SMS (mf. *QFG7H2K9*), au andika *nimelipa QFG7H2K9*",
  paymentRefRejected:
    "Reference hiyo haikubaliki. Angalia namba ya muamala na jaribu tena.",
  itemAdded: "✅ Imeongezwa: {item}",
  membershipReady: "✅ *Uanachama uko tayari!*\nMpango: *{plan}*\n📅 {schedule}",
  backHint: "↩️ _Andika *0* kurudi nyuma_",
  backHome: "🏠 Umerudi kwenye menyu kuu.",
  cartEmptyHint: "🛒 Kikapu ni tupu — chagua namba ya bidhaa kwanza.",
  addressHint: "📍 Tuma anwani ya kufikishia (eneo / mtaa).\n↩️ _Andika *0* kughairi_",
  extraDetailsHint:
    "💬 *Maelezo ya ziada* (lazima)\nMlango, rangi ya nyumba, jina la mlango, ghorofa…\n↩️ _Andika *0* kubadilisha anwani_",
  menuGrocery: "Grocery",
  groceryHubTitle:
    "🛒 *Grocery*\nUnataka nini?\n\n1️⃣ Nunua leo (mara moja)\n2️⃣ Jiunge (utoaji kila wiki/mwezi)",
  restaurantHubTitle:
    "🍲 *Restaurant*\n\n1️⃣ Agiza sasa\n2️⃣ Jiunge uanachama (ukumbusho wa WhatsApp)\n3️⃣ Uanachama wangu\n4️⃣ Special Orders (omba nukuu)",
  restaurantSpecialOrderOption: "4️⃣ Special Orders (omba nukuu)",
  restaurantAllWindowsClosed:
    "⛔ *Dirisha zote za ku-order zimefungwa kwa sasa.*\n\n🕒 Saa sasa (EAT): *{time}*\n\n*Ratiba ya dirisha:*\n{schedule}\n\n✅ Dirisha linalofuata: *{nextLabel}* litafunguliwa saa *{nextTime}*\n🕒 Tuma oda: {nextWindow} ({nextDelivers})\n\n{specialHint}",
  restaurantSlotClosed:
    "⛔ *{label}* — dirisha limefungwa.\n\n🕒 Oda: {orderWindow} ({deliversFor})\n\n✅ Litafunguliwa tena saa *{opensAt}*",
  restaurantChooseSlot: "👉 Chagua namba ya dirisha.\n{slots}",
  restaurantSpecialOrderIntro:
    "📝 *Special Orders* hukuruhusu kuomba chakula maalum kisicho kwenye menu ya leo. Tutakutumia bei, kisha ulipie kabla ya kupika kuanza.",
  restaurantSpecialOrderAskDish:
    "🍲 Tuma jina la chakula unachotaka (mf. Samaki wa nazi, Ndizi nyama).",
  restaurantSpecialOrderAskRequirements:
    "💬 Kuna mahitaji maalum? (bila vitunguu saumu, mafuta kidogo, allergy)\nAndika *-* kuruka.",
  restaurantSpecialOrderAskTime:
    "🕒 Unahitaji kupokea lini?\nTuma kwa format hii: *YYYY-MM-DD HH:MM* (EAT), mf. *2026-08-11 19:30*",
  restaurantSpecialOrderAskAddress:
    "📍 Anwani ya kufikishia (si lazima).\nAndika *-* kuruka.",
  restaurantSpecialOrderTimeInvalid:
    "❌ Format ya muda si sahihi. Tumia: *YYYY-MM-DD HH:MM* (EAT), mf. *2026-08-11 19:30*",
  restaurantSpecialOrderCreated:
    "✅ Ombi la Special Orders limepokelewa.\nHali: *Inasubiri bei*.\nTutakutumia nukuu kwenye WhatsApp likiwa tayari.",
  restaurantSpecialOrderFailed:
    "❌ Imeshindikana kutuma ombi la Special Orders sasa. Tafadhali jaribu tena baada ya muda mfupi.",
  restaurantMembershipChooseSlots:
    "🎫 *Uanachama wa Restaurant*\nChagua muda/muda (moja, mbili, au zote tatu).\nAndika namba, mf. `1` au `1 3`:\n\n1. 🌅 Asubuhi\n2. ☀️ Mchana\n3. 🌙 Usiku",
  restaurantMembershipAddressHint:
    "📍 Tuma anwani ya kufikishia (si lazima).\n↩️ Andika *-* kuruka",
  restaurantMembershipEnrolled:
    "✅ *Uanachama umewashwa!*\nUtapokea ukumbusho wa WhatsApp dirisha likifunguka:\n*{slots}*",
  restaurantMembershipActive: "Tayari una uanachama wa restaurant kwa: *{slots}*",
  restaurantMembershipNone: "Bado hujajiunga na uanachama. Chagua *2* kwenye menyu ya restaurant.",
  restaurantMembershipStatus: "🎫 *Uanachama wako*\nHali: *{status}*\nMuda: *{slots}*",
  restaurantMembershipManageMenu:
    "1. Sitisha wiki 1\n2. Ondoka uanachama\n3. Order chakula sasa",
  restaurantMembershipPausedBot: "✅ Uanachama umesitishwa kwa wiki 1. Ukumbusho utaendelea kiotomatiki.",
  restaurantMembershipLeft: "✅ Umeondoka uanachama wa restaurant. Unaweza kujiunga tena kutoka menyu ya restaurant.",
  restaurantMembershipFailed: "Imeshindikana kujiunga. Jaribu tena au wasiliana nasi.",
  groceryHubOnDemand: "Nunua leo",
  groceryHubSubscribe: "Jiunge",
  groceryHubMySub: "Usajili wangu",
  groceryHubPendingPay: "⏳ Una usajili unasubiri malipo.",
  groceryManageTitle: "📦 *Usajili wako:*\n*{name}* — {status}\n{schedule}",
  groceryManageEdit: "Hariri kikapu",
  groceryManagePause: "Sitisha wiki 1",
  groceryManageShop: "Nunua zaidi (mara moja)",
  groceryManagePay: "Lipa sasa",
  groceryManageResumePay: "Pata kiungo cha malipo",
  groceryManageCancel: "Futa usajili",
  grocerySubscribeTitle:
    "📦 *Jiunge*\n\n1️⃣ Chagua kifurushi kilichotayarishwa\n2️⃣ Jenga kikapu chako (okoa hadi 5%)",
  grocerySubscribePackage: "Kifurushi tayari",
  grocerySubscribeCustom: "Jenga kikapu changu",
  groceryChoosePackage: "📦 *Chagua kifurushi:*\nAndika *namba* ya kifurushi.",
  groceryBuyOnceHint:
    "💡 Unakitaka mara moja bila usajili? Jibu *b1*, *b2*… kufungua checkout ya mara moja kwenye web.",
  groceryBuyOnceLink:
    "🛒 *Nunua *{name}* mara moja*\nHakuna usajili — chagua siku ya kupelekwa na lipia kwenye web:\n{url}",
  groceryNoPackages: "Hakuna vifurushi kwa sasa. Jaribu *Jenga kikapu changu*.",
  groceryHasSubActive: "Tayari una usajili unaotumika. Chaguo hapa chini.",
  groceryPackageEnrolled: "✅ *Umejiunga!*\nKifurushi: *{name}*\n📅 {schedule}",
  subscriptionPendingPay:
    "💳 Maliza malipo ili uanze. Ukimaliza, tuma *nimelipa NAMBA_YA_MPESA*.",
  errorGeneric: "⚠️ Samahani, hitilafu imetokea kwa upande wetu. Tafadhali jaribu tena.",
  payChoosePhone:
    "📱 *Utumie namba ipi kulipia?*\n\n" +
    "1️⃣ Namba hii ({phone})\n" +
    "2️⃣ Namba nyingine\n\n" +
    "Jibu *1* au *2* — au tuma namba yenyewe, mf. *0712 345 678*.\n" +
    "↩️ _Andika *0* au *menyu* kusimamisha malipo na kurudi_",
  payAskPhone:
    "📱 Tuma namba utakayotumia kulipia (mf. *0712 345 678* au *255712345678*).\n" +
    "↩️ _Andika *0* au *menyu* kusimamisha malipo na kurudi_",
  payPhoneInvalid:
    "❌ Namba ya simu si sahihi.\nTuma namba ya Tanzania, mf. *0712 345 678* au *255712345678*.",
  lidAskPhone:
    "👋 Karibu *Monana*!\n" +
    "WhatsApp sasa inaficha namba za simu kwenye chat, hivyo tuma namba yako ya simu " +
    "(mf. *0712 345 678*) ili tuhakiki ni nani wewe na uanze kutumia huduma. Asante!",
  lidPhoneInvalid:
    "❌ Namba ya simu si sahihi.\nTuma namba ya Tanzania, mf. *0712 345 678* au *255712345678*.",
  lidPhoneLinked:
    "✅ Asante! Tumehakiki namba yako *{phone}* — karibu Monana. 💚\n" +
    "Andika *menyu* kuona huduma zote.",
  paymentCancelled:
    "✅ Malipo yamesimamishwa. Oda yako imehifadhiwa — andika *lipa* kulipa baadaye, au *menyu* kuendelea kutumia huduma nyingine.",
};

const MESSAGES: Record<AppLocale, Record<BotMessageKey, string>> = { en: EN, sw: SW };

export function botMessage(locale: AppLocale, key: BotMessageKey, vars?: Record<string, string | number>) {
  let text = MESSAGES[locale][key] ?? MESSAGES.en[key] ?? key;
  if (vars) {
    for (const [k, v] of Object.entries(vars)) {
      text = text.replace(`{${k}}`, String(v));
    }
  }
  return text;
}

export function botMessages(locale: AppLocale) {
  return MESSAGES[locale];
}
