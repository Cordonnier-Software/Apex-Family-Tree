import { Link } from 'react-router-dom';
import AppShell from '@/components/AppShell/AppShell';
import Navbar from '@/components/Navbar/Navbar';
import styles from './GuidePage.module.css';

/* What the interface does not say for itself (#30). Where an action matters it
   is also on screen -- the person panel's + Parent / + Spouse / + Child and Set
   as Home Person buttons, and the hint above the tree -- so this page explains
   the shape of the application rather than standing in for missing controls. */

const TREE_GESTURES: Array<{ gesture: string; result: string }> = [
  { gesture: 'Click a person', result: 'Selects them and opens the side panel: a summary, their photos, and buttons to add a relative, set them as home, or edit.' },
  { gesture: 'Double-click a person', result: 'Opens their full page, with every event, source, claim and story.' },
  { gesture: 'Right-click a person', result: 'Opens a menu with the same actions as the side panel, plus View Details. On a phone, use the side panel instead.' },
];

export default function GuidePage() {
  return (
    <AppShell navbar={<Navbar />}>
      <div className={styles.page}>
        <header className={styles.header}>
          <h1 className={styles.title}>Guide</h1>
          <p className={styles.lede}>
            The parts of Apex Family Tree that are easy to miss. For answers to specific questions
            see the <Link to="/faq">FAQ</Link>; for the words this archive uses see the{' '}
            <Link to="/glossary">Glossary</Link>.
          </p>
        </header>

        <section className={styles.section} id="tree">
          <h2>Working with the tree</h2>
          <p>A person on the tree responds to three gestures:</p>
          <dl className={styles.facts}>
            {TREE_GESTURES.map((g) => (
              <div className={styles.fact} key={g.gesture}>
                <dt>{g.gesture}</dt>
                <dd>{g.result}</dd>
              </div>
            ))}
          </dl>
          <p className={styles.aside}>
            The <strong>Layout</strong> and <strong>Depth</strong> controls above the tree choose
            whether it runs up the page or across it, and how many generations it draws either way
            from the person at the centre.
          </p>
        </section>

        <section className={styles.section} id="relatives">
          <h2>Adding relatives</h2>
          <p>
            The quickest way to grow the tree is from a person who is already on it. Click them,
            then in the side panel choose <strong>+ Parent</strong>, <strong>+ Spouse</strong> or{' '}
            <strong>+ Child</strong>. The Add Person wizard opens with that relationship already
            set, so the new person is linked the moment you save.
          </p>
          <p>
            The same three choices are in the right-click menu.
          </p>
        </section>

        <section className={styles.section} id="home">
          <h2>Setting the home person</h2>
          <p>
            The home person is the one the tree opens on and the one the house button returns to.
            Click a person and choose <strong>Set as Home Person</strong>. It is saved
            for your own account, so changing it does not move anyone else&rsquo;s tree, and the
            tree re-centres straight away.
          </p>
        </section>

        <section className={styles.section} id="wizard-or-editor">
          <h2>The wizard and the editor</h2>
          <p>There are two ways to put a person in, and they suit different jobs:</p>
          <ul className={styles.steps}>
            <li>
              <strong>Add Person</strong> (the wizard) walks through four steps &mdash; personal
              info, vital events, relationships, then media and notes &mdash; and is for creating
              someone new. Most fields are optional; fill in what you know.
            </li>
            <li>
              <strong>Edit</strong> (the editor, from the side panel or the right-click menu) is
              for changing one thing at a time. It saves each section on its own, so you do not
              have to walk through every step to fix a date.
            </li>
          </ul>
          <p className={styles.note}>
            When a person you are linking does not exist yet, choose <strong>New person</strong>{' '}
            inside the relationships step. It asks only for a name and sex, links them, and leaves
            the rest for later.
          </p>
        </section>

        <section className={styles.section} id="places">
          <h2>Places</h2>
          <p>
            A place field suggests places that already exist as you type, so the same town is not
            entered three ways. If what you need is more specific &mdash; a street address inside
            a town &mdash; the field can create it within that locality rather than as a separate,
            unconnected place.
          </p>
        </section>

        <section className={styles.section} id="search">
          <h2>Searching and filtering</h2>
          <p>
            The search box in the left sidebar looks across names, places and dates. While a
            search or filter is active, matching people are highlighted on the tree and everyone
            else is dimmed, so you can see where in the family they sit. A <strong>Saved</strong>{' '}
            badge marks that your filters are kept between visits; use <strong>Clear all</strong>
            when you are done.
          </p>
          <p>
            The same sidebar narrows to artifacts, stories and places on those pages, with filters
            suited to each.
          </p>
        </section>

        <footer className={styles.footer}>
          <p>
            The full written guides, including backup and GEDCOM, are in the project&rsquo;s{' '}
            <code>Docs/Guides</code> folder.
          </p>
        </footer>
      </div>
    </AppShell>
  );
}
