import { useDesk } from "./desk";
import { Panel } from "./panel";

const groups: [string, [string, string][]][] = [
  [
    "Today and open mail",
    [
      ["1 to 3", "Pick a ready answer"],
      ["Enter", "Send the answer you picked"],
      ["L", "Send it later"],
      ["W", "Say it in your own words"],
      ["R", "Write it yourself"],
      ["E", "Done"],
      ["H", "Snooze"],
      ["J and K", "Next and previous"],
      ["O", "Open every message"],
    ],
  ],
  [
    "Lists",
    [
      ["J and K", "Move down and up"],
      ["Enter", "Open"],
      ["Esc", "Back to the list"],
      ["X", "Select, or keep while skimming"],
      ["S", "Star"],
      ["U", "Mark unread"],
      ["#", "Move to trash"],
    ],
  ],
  [
    "Mail in a shared mailbox",
    [
      ["I", "Take it, or let go of it"],
      ["G", "Give it to someone"],
      ["N", "Write a note to the others"],
    ],
  ],
  [
    "An open task",
    [
      ["Y", "Yes to what it wants to do"],
      ["N", "No"],
      ["1 to 4", "Pick an answer to its question"],
      ["O", "Read all emails before they leave"],
      ["R", "Change the open one"],
      ["#", "Leave the open one out"],
    ],
  ],
  [
    "Anywhere",
    [
      ["Q", "Open the task that needs you"],
      ["Z", "Undo, or take back a message"],
      ["/", "Search, ask or tell"],
      ["C", "Write a message"],
      ["⌘ Enter", "Send what you're writing"],
      ["T", "Today"],
      ["A", "Mail kept aside, on Today"],
      ["M", "Switch mailbox"],
      [",", "Settings"],
      ["1 to 4", "Reply, Waiting, Read and Rest"],
      ["?", "This list"],
    ],
  ],
];

export function Shortcuts() {
  const { boxes } = useDesk();
  // Keys for shared mail only mean something to people who have it.
  const shown = groups.filter(
    ([name]) => !name.includes("shared") || boxes.some((box) => box.shared),
  );
  return (
    <Panel title="Keyboard shortcuts">
      <div className="grid gap-7">
        {shown.map(([name, keys]) => (
          <section key={name}>
            <h3 className="mb-1.5 text-lg font-semibold">{name}</h3>
            <dl>
              {keys.map(([key, does]) => (
                <div key={does} className="flex items-center gap-4 border-t py-1.5">
                  <dt className="order-2">{does}</dt>
                  <dd className="w-20 shrink-0">
                    <span className="key">{key}</span>
                  </dd>
                </div>
              ))}
            </dl>
          </section>
        ))}
      </div>
    </Panel>
  );
}
