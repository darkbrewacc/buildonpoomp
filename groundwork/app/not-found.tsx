import Link from "next/link";
import { TopBar } from "@/components/ui";

export default function NotFound() {
  return (
    <>
      <TopBar />
      <main id="main">
        <div className="column">
          <h1 className="title">That page does not exist</h1>
          <p className="subline">
            A token report needs a full Solana token address, 32 to 44 characters long. Paste one into the search box
            above, or go back to the index.
          </p>
          <p style={{ marginTop: 16 }}>
            <Link className="btn" href="/">
              Open the index
            </Link>
          </p>
        </div>
      </main>
    </>
  );
}
