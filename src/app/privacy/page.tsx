import Link from "next/link";

export const metadata = { title: "Your data in Veyra" };
export default function Privacy() {
  return (
    <main className="shell prose stack" style={{ paddingTop: 28 }}>
      <Link href="/">Back to Veyra</Link>
      <h1>How Veyra handles your data</h1>
      <p>Veyra is an early test version for invited people. This page says in plain words what it reads, keeps and deletes.</p>
      <h2>What you choose to share</h2>
      <ul><li><strong>What you type in.</strong> Saved as you entered it.</li><li><strong>What you say.</strong> Your browser turns your speech into text, and may send the sound to its own speech service: Google in Chrome, Microsoft in Edge, Apple in Safari. Veyra gets only the text, and saves it only when you press Save. It never receives or keeps the recording. The microphone is on only after you tap it.</li><li><strong>Statement PDFs.</strong> Opened in your browser. The file and its password are never uploaded or kept. The transactions you confirm are saved, including the bank's description of each one and the last four digits of the account.</li><li><strong>Gmail.</strong> Off until you give permission, separately for each Gmail address. Google's permission covers the whole inbox, but Veyra searches only for payment and bill emails, when you ask it to, inside your browser. It saves the amount, date, shop, account, reference number and any items listed. It also saves the Gmail address, when you gave permission and which of your accounts it belongs to. It does not save or upload the email. What Veyra gets from Google is used only to show you your own records. It follows the Google API Services User Data Policy, including its Limited Use rules.</li></ul>
      <h2>What Veyra never does</h2>
      <ul><li>Ask for a banking password, PIN or OTP.</li><li>Sell your data, or use it for loan or credit card offers.</li><li>Move money or make payments.</li></ul>
      <h2>Where it is kept</h2>
      <p>With an account, your records are stored in a Supabase database, encrypted in transit and at rest. Access rules let only your sign-in read them through the app. The person running this test can access the database to keep it working. Without an account, records stay in your browser and are not encrypted by Veyra, so use a device only you can unlock.</p>
      <p>If you turn on email alerts, the category name, amount spent and limit are sent to your email address through the test's mail provider.</p>
      <h2>Your control</h2>
      <ul><li>Turn off any Gmail address at any time in Settings. Reading stops at once.</li><li>Download your records as a CSV file.</li><li>Delete your records or your whole account. It happens immediately and cannot be undone. If a backup was made, your data is removed from it separately by the person running the test.</li></ul>
      <p>For questions, contact the person who invited you.</p>
    </main>
  );
}
