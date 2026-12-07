import { STUDIO_LOCATION, STUDIO_DIRECTIONS } from '@/lib/studio-location';
import { OPEN_PLAY_PRICING } from '@/lib/open-play-age-pricing';
import styles from '@/app/(public)/home.module.css';
import { CLASS_START_NOTE, CLASS_PRE_REGISTRATION_NOTE, classSizeLabel } from '@/lib/class-config';
import { PastelButton, PastelCard } from '@/components/pastel/PastelPrimitives';
import {
  WEEKDAY_COLUMNS,
  buildGeneralWeeklySchedule,
  groupPublicClassSeries,
  timeOnlyLabel,
} from '@/lib/public-classes';
import { getPublicClasses } from '@/lib/public-class-data';
import Image from 'next/image';
import Link from 'next/link';
import { Suspense } from 'react';
import CrowdLevelCard from '@/components/crowd/CrowdLevelCard';

const siteUrl = process.env.NEXT_PUBLIC_SITE_URL || 'https://thelittlewanderers.com';

const localBusinessJsonLd = {
  '@context': 'https://schema.org',
  '@type': 'LocalBusiness',
  name: 'Little Wanderers Play Studio & Cafe',
  alternateName: 'Little Wanderers West Hartford',
  url: siteUrl,
  logo: `${siteUrl}/logo.png`,
  image: `${siteUrl}/play-studio.jpg`,
  description:
    'Little Wanderers Play Studio & Cafe is an indoor play cafe for kids ages 0–6 and their grown-ups in Bishop’s Corner, West Hartford, CT.',
  address: {
    '@type': 'PostalAddress',
    addressLocality: 'West Hartford',
    addressRegion: 'CT',
    addressCountry: 'US',
  },
  areaServed: [
    {
      '@type': 'City',
      name: 'West Hartford',
    },
    {
      '@type': 'State',
      name: 'Connecticut',
    },
  ],
  sameAs: [
    'https://www.instagram.com/littlewanderers.weha',
    'https://facebook.com/littlewanderers.weha',
  ],
};

async function WeeklyClassPreview() {
  const classItems = await getPublicClasses(80);
  const weeklyClassSchedule = buildGeneralWeeklySchedule(groupPublicClassSeries(classItems));
  const hasWeeklyClasses = WEEKDAY_COLUMNS.some((day) => (weeklyClassSchedule.get(day.value) ?? []).length > 0);
  return (
    <div className={styles.classWeekStrip}>
      {WEEKDAY_COLUMNS.map((day) => {
        const dayItems = weeklyClassSchedule.get(day.value) ?? [];
        return (
          <div className={styles.classWeekColumn} key={day.value}>
            <div className={styles.classWeekDayLabel}>{day.label}</div>
            <div className={styles.classWeekSlots}>
              {dayItems.length === 0 ? (
                <Link className={`${styles.classWeekSlot} ${styles.classWeekSlotEmpty}`} href="/classes">
                  <span className={styles.classWeekTime}>{hasWeeklyClasses ? 'Open' : 'Soon'}</span>
                  <span className={styles.classWeekTitle}>{hasWeeklyClasses ? 'Open play' : 'Classes'}</span>
                </Link>
              ) : dayItems.slice(0, 2).map((item) => (
                <Link className={styles.classWeekSlot} href={`/classes?class=${encodeURIComponent(item.id)}`} key={item.id}>
                  <span className={styles.classWeekTime}>{timeOnlyLabel(item.start_time)}</span>
                  <span className={styles.classWeekTitle}>{item.title}</span>
                  <span className={styles.classWeekMeta}>{item.age_range ?? 'Ages TBA'} · {classSizeLabel(item.capacity)}</span>
                </Link>
              ))}
            </div>
          </div>
        );
      })}
    </div>
  );
}

export default async function HomeComingSoon() {
  return (
    <main className={styles.page}>
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: JSON.stringify(localBusinessJsonLd) }}
      />
      <section className={styles.hero}>
        <div className={styles.left}>
          <p className={styles.eyebrow}>West Hartford · Play studio &amp; cafe · Ages 0–6</p>
          <h1>A little play.<br /><span>A little pause.</span></h1>
          <p className={styles.openingHours}><span>Open everyday</span><strong>9am–6pm</strong></p>
          <p>A thoughtful indoor play space for curious little ones, and a cozy cafe for their grown-ups. We’re ready for our first little adventures together.</p>
          <div className={styles.heroActions}><PastelButton href="/open-play">Reserve Open Play →</PastelButton><Link href="/classes">Explore classes</Link></div>
          <p className={styles.heroLocation}>
            <strong>Find us in {STUDIO_LOCATION}</strong>
            {STUDIO_DIRECTIONS}{' '}
            <Link href="/visit-us">Directions &amp; parking →</Link>
          </p>
          <CrowdLevelCard compact showHours={false} />
        </div>
        <div className={styles.right}><PastelCard><div className={styles.heroImageFrame}><Image src="/play-studio.jpg" alt="Little Wanderers play studio with a purple foam pit, climbing structure, and slide" width={1280} height={749} priority sizes="(max-width: 980px) calc(100vw - 72px), (max-width: 1400px) 50vw, 700px" /></div></PastelCard><p className={styles.photoCaption}>Room to explore. Space to take a breath.</p></div>
      </section>
      <section className={styles.openingNote} aria-label="Plan your visit"><div><span className={styles.eyebrow}>Come play</span><h2>Your little everyday adventure.</h2><p>Our play studio and cafe are fully open. Reserve an arrival window, settle in, and enjoy time together.</p></div><div className={styles.quickFacts}><p><strong>Open everyday 9am–6pm</strong><span>Check the calendar for private events and closures</span></p><p><strong>Arrive during your reserved hour</strong><span>Stay and play until closing</span></p><p><strong>Weekend reservations highly recommended</strong><span>6 children per hourly arrival window</span></p></div></section>
      <section className={styles.explore} aria-label="Ways to wander"><Link href="/open-play"><span className={styles.eyebrow}>Drop in, settle in</span><h2>Open play</h2><p>{OPEN_PLAY_PRICING.freeLabel} free · {OPEN_PLAY_PRICING.infantLabel} $10.<br />{OPEN_PLAY_PRICING.standardLabel} $16 · Additional children $10.</p><strong>View calendar &amp; arrival times →</strong></Link><Link href="/pricing#memberships"><span className={styles.eyebrow}>Make it your little ritual</span><h2>Monthly membership</h2><p>$60/month for your first child.<br />+$20/month per eligible sibling.</p><strong>Explore memberships →</strong></Link><Link href="/gift-cards"><span className={styles.eyebrow}>Give a little wonder</span><h2>Gift cards</h2><p>A thoughtful gift for a little explorer<br />and their favorite grown-up.</p><strong>Find a gift card →</strong></Link></section>

      <section className={`${styles.partyFeature} ${styles.classFeature}`}>
        <div className={styles.classFeatureCopy}>
          <p className={styles.partyEyebrow}>Class registration</p>
          <h2>Find your next class</h2>
          <p>{CLASS_START_NOTE}</p>
          <p>
            Choose your class dates, sign in, and pay securely to confirm your child’s place. All families are welcome.
          </p>
          <p><strong>{CLASS_PRE_REGISTRATION_NOTE}</strong></p>
          <p className={styles.accessNote}>Sign-in brings you back to choose dates and complete registration.</p>
        </div>
        <div className={styles.classPreviewPanel} aria-label="Weekly class schedule preview">
          <div className={styles.classPreviewHeader}>
            <span>Weekly class map</span>
            <Link href="/classes">View all</Link>
          </div>
          <Suspense fallback={<div role="status" style={{ minHeight: 200 }}>Loading the weekly schedule…</div>}>
            <WeeklyClassPreview />
          </Suspense>
        </div>
        <div className={styles.classFeatureAction}>
          <PastelButton href="/classes">
            <span>View classes</span>
            <small>Choose dates and reserve your place</small>
          </PastelButton>
        </div>
      </section>

      <section className={styles.partyFeature}><div><p className={styles.partyEyebrow}>Celebrate with us</p><h2>A little party. A big memory.</h2><p>Explore our party spaces, packages, and available dates for your next celebration.</p></div><PastelButton href="/party" secondary>Explore birthday parties →</PastelButton></section>
      <footer className={styles.homeFooter}><p>{STUDIO_LOCATION}. {STUDIO_DIRECTIONS}</p><div><Link href="/visit-us">Directions &amp; parking</Link><Link href="/cafe">Our cafe</Link><a href="https://www.instagram.com/littlewanderers.weha" target="_blank" rel="noreferrer">Instagram</a><Link href="/contact">Say hello</Link></div></footer>
    </main>
  );
}
