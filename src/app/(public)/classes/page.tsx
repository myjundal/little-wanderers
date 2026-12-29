import JanuarySeriesInterest from '@/components/classes/JanuarySeriesInterest';
import Link from 'next/link';
import styles from './winter-classes.module.css';

export const metadata = {
  title: 'Winter 2027 Classes — Little Wanderers',
  description: 'Explore January and February 2027 classes at Little Wanderers, including Little Theatre & Tales with Playhouse Theatre Academy.',
};

export default function ClassesPage() {
  return (
    <main className={styles.page}>
      <header className={styles.hero}>
        <p className={styles.eyebrow}>Little Wanderers · Winter 2027</p>
        <h1>New year,<br />new adventures.</h1>
        <p>A little imagination. A new discovery.<br />Playful classes to grow together this winter.</p>
        <div className={styles.months}><a href="#january">Explore January <span aria-hidden="true">↘</span></a><a href="#february">Explore February <span aria-hidden="true">↘</span></a></div>
        <span className={styles.sparkle} aria-hidden="true">✧</span>
      </header>
      <section id="january" className={styles.month} aria-labelledby="january-title">
        <div className={styles.sectionHeading}><h2 id="january-title">Starting in January</h2><span>2027</span></div>
        <article className={styles.feature}>
          <div className={styles.featureBody}>
            <span className={styles.confirmed}>Registration open</span>
            <h3>Little Theatre &amp; Tales</h3>
            <p className={styles.partner}>In partnership with Playhouse Theatre Academy</p>
            <div className={styles.tags}><span>Ages 0–2 with caregivers</span><span>45 minutes</span></div>
            <p>Explore music, movement, sensory play, imagination, and storytelling together.</p>
            <p className={styles.artist}>Teaching artist: Meg Jabaily</p>
          </div>
          <div className={styles.schedule}>
            <p className={styles.eyebrow}>Four Thursdays · One little adventure</p>
            <strong className={styles.time}>10:00–10:45 AM</strong>
            <p>January 7, 14, 21 &amp; 28, 2027</p>
            <p className={styles.timezone}>All times Eastern</p>
            <dl className={styles.prices}><div><dt>Four-class series</dt><dd>$120</dd></div><div><dt>Drop-in</dt><dd>$30</dd></div><div><dt>Additional sibling series</dt><dd>$100</dd></div></dl>
            <Link className={styles.registration} href="/landing/classschedule#class-date-booking">Register &amp; pay</Link>
            <p className={styles.registrationNote}>8 children per class. Payment confirms your seat.<br />For the $100 sibling series, pay for the first child’s four dates, then select the next child and all four dates.</p>
          </div>
        </article>
        <div className={styles.januaryGrid}>
          <article className={styles.card}>
            <span className={styles.confirmed}>Registration open</span><h3>Juega en Español</h3>
            <p className={styles.details}>Ages 2–4 · Drop-off · 8 children per class</p>
            <p><strong>Mondays 10:30–11:00 AM</strong><br />January 11, 18 &amp; 25, 2027 · Eastern</p>
            <p>30-minute class with Señora Lauren. Explore Spanish through stories, movement, games and hands-on creative activities.</p>
            <dl className={styles.prices}><div><dt>Three-class series</dt><dd>$75</dd></div><div><dt>Drop-in</dt><dd>$25</dd></div></dl>
            <Link className={styles.registration} href="/landing/classschedule#class-date-booking">Register &amp; pay</Link>
            <p className={styles.muted}>Choose the three-class series or individual dates. Payment confirms your seat.</p>
          </article>
          <article className={styles.card}>
            <span className={styles.confirmed}>Registration open</span><h3>PreK+ Ballet</h3>
            <p className={styles.details}>Ages 3–5 · Drop-off · 8 children per class</p>
            <p><strong>Wednesdays 4:00–4:45 PM</strong><br />Beginning January 6, 2027<br />January 6, 13, 20 &amp; 27 · Eastern</p>
            <p>45-minute class with Ms. Nadia. Explore beginner ballet steps and creative movement.</p>
            <dl className={styles.prices}><div><dt>Four-class series</dt><dd>$100</dd></div><div><dt>Drop-in</dt><dd>$25</dd></div><div><dt>Additional sibling series</dt><dd>$90</dd></div></dl>
            <Link className={styles.registration} href="/landing/classschedule#class-date-booking">Register &amp; pay</Link>
            <p className={styles.muted}>For the $90 sibling series, complete the first child’s four Ballet dates, then select the next child and all four Ballet dates. Payment confirms your seat.</p>
          </article>
          <article className={styles.card}>
            <span className={styles.confirmed}>Registration open</span><h3>Music</h3>
            <p className={styles.details}>Ages 0–2 with caregivers · 8 children per class</p>
            <p><strong>Mondays 9:30–10:15 AM</strong><br />January 4, 11, 18 &amp; 25, 2027 · Eastern</p>
            <p>30 minutes of guided music + 15 minutes of free play with instruments.</p>
            <dl className={styles.prices}><div><dt>Four-class series</dt><dd>$120</dd></div><div><dt>Drop-in</dt><dd>$30</dd></div><div><dt>Additional sibling series</dt><dd>$100</dd></div></dl>
            <Link className={styles.registration} href="/landing/classschedule#class-date-booking">Register &amp; pay</Link>
            <p className={styles.muted}>For the $100 sibling series, complete the first child’s four Music dates, then select the next child and all four Music dates. Payment confirms your seat.</p>
          </article>
        </div>
      </section>
      <section id="february" className={styles.month} aria-labelledby="february-title">
        <div className={styles.sectionHeading}><h2 id="february-title">Starting in February</h2><span>2027</span></div>
        <div className={styles.februaryGrid}>
          <article className={styles.card}>
            <span className={styles.soon}>Coming Soon</span><h3>Page to Stage</h3>
            <p className={styles.partner}>In partnership with Playhouse Theatre Academy</p>
            <p className={styles.details}>Ages 4–6 · After-school, drop-off · 60 minutes</p>
            <p>Children’s literature comes to life through creative drama, imaginative play, music, movement, and hands-on activities that invite young learners to step inside the stories they read.</p>
            <p className={styles.artist}>Teaching artist: Shaughn Aderhold</p>
            <p className={styles.muted}>Beginning February · Dates and time to be announced</p>
          </article>
          <article className={styles.card}><span className={styles.soon}>Coming Soon</span><h3>Art</h3><p>Beginning February</p><p className={styles.muted}>Dates and time to be announced</p></article>
        </div>
      </section>
      <JanuarySeriesInterest />
      <p className={styles.footerNote}>A season of stories, movement &amp; little discoveries.</p>
    </main>
  );
}
