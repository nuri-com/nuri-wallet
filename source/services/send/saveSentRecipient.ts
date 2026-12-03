// services/send/saveSentRecipient.ts
// A recipient the user named on the recipient step becomes a contact once the
// send went out, if the confirm step's "Save as contact" stayed on. Written
// only into the book of the account that sent (taken when the recipient was
// chosen): a wallet switch in between closes that book and nothing is written.
import { ADDRESS_BOOK_CHANGED_EVENT } from "../../components/AddressBookSuggestions";
import { sentRecipientWrite } from "../../lib/send/newRecipient";
import type { SendRecipient } from "../../lib/send/sendRouting";
import { getAddressBook } from "../addressBook/AddressBookService";
import { EventBus } from "../events/AppEventBusService";

type Book = Awaited<ReturnType<typeof getAddressBook>>;

/** The book a later save goes into: the one open now, or null when none opens. */
export function originBookForSave(): Promise<Book | null> {
  return getAddressBook().catch((): null => null);
}

/** Save the named recipient. Best effort: a failure leaves the book as it was. */
export async function saveSentRecipient(
  origin: Promise<Book | null>,
  recipient: SendRecipient,
): Promise<void> {
  try {
    const book = await origin;
    if (!book || (await getAddressBook()) !== book) return;
    const write = sentRecipientWrite(await book.current(), recipient);
    if (!write) return;
    if (write.id) await book.update(write.id, write.input);
    else await book.add(write.input);
    EventBus.emit(ADDRESS_BOOK_CHANGED_EVENT);
  } catch {
    // Never log the address or the name.
  }
}
