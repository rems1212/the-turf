import { useEffect } from 'react';
import { route } from './config/routes';
import GlobalHeader from './GlobalHeader';
import Footer from './Footer';

const sections = [
  {
    id: 'introduction',
    number: '01',
    title: 'Introduction',
    content: (
      <>
        <p>Welcome to Clift, a sports tournament registration, organization, and management platform.</p>
        <p>Clift connects players, teams, sports facilities, turf owners, scorers, referees, and tournament organizers through organized sporting competitions.</p>
        <p>Our supported sports may include:</p>
        <ul>
          <li>Cricket</li>
          <li>Football</li>
          <li>Badminton</li>
          <li>Tennis</li>
          <li>Other sports introduced by Clift</li>
        </ul>
        <p>By registering, making a payment, joining a team, or participating in a tournament, users agree to these Terms &amp; Conditions.</p>
        <p>The legal operator identified on the website and payment checkout is responsible for providing Clift&apos;s services. References to Clift Private Limited will apply once that company is incorporated and becomes the operator.</p>
      </>
    ),
  },
  {
    id: 'player-registration',
    number: '02',
    title: 'Player Registration and Eligibility',
    content: (
      <ol>
        <li>Players must provide accurate personal and registration information.</li>
        <li>Each player must register in the appropriate sport, age group, and tournament category.</li>
        <li>Players below 18 years of age require parental or legal guardian consent.</li>
        <li>Clift may request identity and age verification.</li>
        <li>Providing false information may result in disqualification.</li>
        <li>Registration is confirmed after successful payment and approval, where applicable.</li>
        <li>Players must comply with the rules of their selected tournament.</li>
      </ol>
    ),
  },
  {
    id: 'individual-team-registration',
    number: '03',
    title: 'Individual and Team Registration',
    content: (
      <>
        <p>Clift offers separate registration arrangements for individual players and team-based competitions.</p>
        <p>For team tournaments:</p>
        <ol>
          <li>Every team must appoint an authorized captain.</li>
          <li>The captain represents the team for tournament communications, registration, and prize collection.</li>
          <li>Team members are responsible for selecting and authorizing their captain.</li>
          <li>The captain must provide accurate details of all registered players.</li>
          <li>Players cannot participate for an unregistered team without authorization.</li>
          <li>Player changes and substitutions must follow tournament rules.</li>
          <li>Clift may require confirmation of the captain&apos;s appointment from team members.</li>
        </ol>
      </>
    ),
  },
  {
    id: 'registration-fees',
    number: '04',
    title: 'Registration Fees and Payment Policy',
    content: (
      <ol>
        <li>Registration fees vary depending on the sport, tournament format, category, and venue.</li>
        <li>The applicable fee will be displayed before checkout.</li>
        <li>All payments must be made through Clift&apos;s authorized payment methods.</li>
        <li>Registration is confirmed only after payment verification.</li>
        <li>Any applicable taxes or payment charges will be disclosed before payment.</li>
        <li>Players must not submit fraudulent transactions or misuse payment services.</li>
        <li>Clift may charge disclosed platform, administration, or tournament participation fees.</li>
      </ol>
    ),
  },
  {
    id: 'prize-money',
    number: '05',
    title: 'Prize Money Distribution',
    content: (
      <>
        <p>Clift may award prize money to champion teams, runner-up teams, and other eligible winners.</p>
        <h3>Prize distribution conditions</h3>
        <ol>
          <li>Prize amounts will be announced before tournament registration.</li>
          <li>Champion and runner-up teams will receive the announced prizes after result verification.</li>
          <li>Eligible prize payments will ordinarily be processed within <strong>24–48 hours after completion of the relevant tournament or final match</strong>.</li>
          <li>Payouts are subject to result confirmation, banking requirements, identity verification, and resolution of any material disputes.</li>
          <li>For team tournaments, prize money may be transferred to the registered and authorized team captain.</li>
          <li>The captain is responsible for distributing the received amount among teammates according to their internal agreement.</li>
          <li>Clift is not responsible for a captain&apos;s subsequent unauthorized retention or misuse of prize money where Clift has correctly paid the duly authorized recipient.</li>
          <li>The teammates who appointed the captain are responsible for their internal prize-sharing arrangements.</li>
          <li>Clift may assist by providing payment confirmation and tournament records.</li>
          <li>Clift remains responsible for its own payment errors, negligence, fraud, and other liabilities that cannot legally be excluded.</li>
        </ol>
        <div className="terms-example">
          <strong>Example:</strong>
          <p>If a winning team receives ₹10,000 through its authorized captain, that captain must distribute the amount according to the team&apos;s agreement. If the captain refuses to distribute it, the dispute is ordinarily between the captain and teammates, provided Clift correctly fulfilled its payment obligations.</p>
        </div>
      </>
    ),
  },
  {
    id: 'official-payments',
    number: '06',
    title: 'Scorer, Referee, and Official Payments',
    content: (
      <ol>
        <li>Clift may appoint scorers, referees, umpires, and other tournament officials.</li>
        <li>Their fees will be agreed upon before the relevant assignment.</li>
        <li>Eligible payments will ordinarily be processed within <strong>24–48 hours after completion of the assigned match</strong>, subject to verification.</li>
        <li>Officials must submit accurate results and fulfill their agreed duties.</li>
        <li>Fraudulent scoring, manipulation, or intentional misreporting may result in disciplinary action and lawful withholding of disputed payments.</li>
        <li>Officials are responsible for providing accurate bank or payment details.</li>
      </ol>
    ),
  },
  {
    id: 'cancellation-refunds',
    number: '07',
    title: 'Cancellation and Refund Policy',
    content: (
      <>
        <p><strong>Confirmed player registrations are generally non-refundable</strong>, subject to the exceptions below and applicable law.</p>
        <ol>
          <li>Players who voluntarily withdraw after confirmation are not ordinarily eligible for refunds.</li>
          <li>Personal emergencies, injuries, illness, or schedule conflicts do not automatically qualify for refunds.</li>
          <li>Players unable to participate may request an eligible substitute under Section 8.</li>
          <li>A player who fails to appear for a scheduled match is not ordinarily entitled to a refund.</li>
          <li>Verified duplicate or erroneous payments will be reviewed and refunded where applicable.</li>
          <li>If Clift cancels a tournament and does not provide an accepted alternative, eligible registration payments will be refunded.</li>
          <li>Where a tournament is postponed, Clift will communicate the revised schedule and applicable refund or transfer options.</li>
          <li>Approved refunds will ordinarily be initiated within 5–7 business days to the original payment method. The receiving bank or payment provider may require additional processing time.</li>
          <li>Nothing in this policy restricts mandatory consumer rights or remedies for services not provided as legally required.</li>
        </ol>
      </>
    ),
  },
  {
    id: 'injury-replacement',
    number: '08',
    title: 'Injury and Player Replacement Policy',
    content: (
      <>
        <p>If a player is injured or becomes medically unfit before or during a tournament:</p>
        <ol>
          <li>The player must inform the captain or tournament organizer.</li>
          <li>Injury does not automatically qualify the player for a registration fee refund.</li>
          <li>An eligible replacement player may be nominated where the tournament rules permit substitutions.</li>
          <li>The replacement must meet the tournament&apos;s age, identity, and eligibility criteria.</li>
          <li>Replacement requests must be approved by Clift or the authorized organizer.</li>
          <li>The replacement will occupy the original player&apos;s registered position where permitted.</li>
          <li>Additional registration fees will not ordinarily be charged for an approved direct replacement unless a disclosed tournament-specific rule provides otherwise.</li>
          <li>If a replacement is not permitted or available, the team must continue under the applicable tournament rules.</li>
        </ol>
      </>
    ),
  },
  {
    id: 'captain-responsibilities',
    number: '09',
    title: 'Team Captain Responsibilities',
    content: (
      <>
        <p>The captain is responsible for:</p>
        <ul>
          <li>Managing the team roster and player details.</li>
          <li>Communicating match schedules.</li>
          <li>Ensuring players follow tournament rules.</li>
          <li>Requesting permitted player substitutions.</li>
          <li>Coordinating with scorers and organizers.</li>
          <li>Receiving team prize money when authorized.</li>
          <li>Distributing prize money fairly under the team&apos;s agreed arrangement.</li>
          <li>Resolving internal team matters.</li>
        </ul>
        <p>Clift may request written or electronic evidence of captain authorization before releasing team prizes.</p>
      </>
    ),
  },
  {
    id: 'fair-play',
    number: '10',
    title: 'Tournament Rules and Fair Play',
    content: (
      <ol>
        <li>All players must respect opponents, teammates, scorers, referees, and venue staff.</li>
        <li>Cheating, match-fixing, fraudulent registrations, and result manipulation are prohibited.</li>
        <li>Physical violence, threats, harassment, and discriminatory conduct are prohibited.</li>
        <li>Players must follow the rules of their sport and the specific tournament.</li>
        <li>Serious violations may result in suspension or disqualification.</li>
        <li>Official match decisions are subject to the tournament&apos;s published appeal process.</li>
        <li>Clift may investigate suspected misconduct before confirming results or releasing disputed prizes.</li>
      </ol>
    ),
  },
  {
    id: 'health-safety',
    number: '11',
    title: 'Health, Safety, and Injury Liability',
    content: (
      <ol>
        <li>Participants acknowledge that sporting activities involve inherent physical risks.</li>
        <li>Players are responsible for assessing their fitness to participate.</li>
        <li>Appropriate protective equipment must be used where required.</li>
        <li>Injuries must be reported promptly to match officials.</li>
        <li>Clift does not automatically provide medical or accident insurance unless expressly stated.</li>
        <li>Players are ordinarily responsible for personal medical expenses, except where another party is legally liable.</li>
        <li>Clift does not exclude responsibility for injuries caused by its own negligence or other legally non-excludable obligations.</li>
        <li>Clift may suspend a match where serious safety concerns arise.</li>
      </ol>
    ),
  },
  {
    id: 'turf-facilities',
    number: '12',
    title: 'Turf and Sports Facility Registration',
    content: (
      <ol>
        <li>Turf owners and sports facilities must provide accurate venue information.</li>
        <li>Facilities must comply with applicable safety and legal requirements.</li>
        <li>Venue operators are responsible for maintaining their premises and equipment to the extent required by law.</li>
        <li>Facility listing fees, venue charges, and payment arrangements will be disclosed separately.</li>
        <li>Clift may suspend listings involving serious safety concerns, misrepresentation, or contractual violations.</li>
        <li>Turf owners must honor confirmed arrangements according to their agreement with Clift.</li>
      </ol>
    ),
  },
  {
    id: 'match-scheduling',
    number: '13',
    title: 'Match Scheduling and Tournament Changes',
    content: (
      <>
        <p>Clift may reschedule, postpone, relocate, or cancel matches due to:</p>
        <ul>
          <li>Adverse weather conditions</li>
        </ul>
      </>
    ),
  },
];

function TermsAndConditionsPage() {
  useEffect(() => {
    document.title = 'Terms & Conditions | CLIFT';
  }, []);

  return (
    <div className="page-shell terms-page">
      <GlobalHeader />
      <main>
        <section className="terms-hero">
          <div className="container">
            <nav className="terms-breadcrumb" aria-label="Breadcrumb">
              <a href={route('/')}>Home</a>
              <span aria-hidden="true">/</span>
              <span aria-current="page">Terms &amp; Conditions</span>
            </nav>
            <div className="terms-hero-grid">
              <div>
                <span className="section-kicker">LEGAL DOCUMENT</span>
                <h1>Terms &amp; Conditions</h1>
                <p>Please read these terms carefully before using the CLIFT platform.</p>
              </div>
              <dl className="terms-meta" aria-label="Document details">
                <div><dt>Brand</dt><dd>Clift</dd></div>
                <div><dt>Effective date</dt><dd>[Date of publication]</dd></div>
              </dl>
            </div>
          </div>
        </section>

        <div className="container terms-layout">
          <aside className="terms-toc" aria-label="Table of contents">
            <p>Table of contents</p>
            <nav>
              {sections.map((section) => (
                <a key={section.id} href={`#${section.id}`}>
                  <span>{section.number}</span>
                  <strong>{section.title}</strong>
                </a>
              ))}
            </nav>
          </aside>

          <article className="terms-document">
            <header className="terms-document-header">
              <div>
                <span>CLIFT</span>
                <h2>Terms &amp; Conditions</h2>
              </div>
              <dl>
                <div><dt>Brand Name</dt><dd>Clift</dd></div>
                <div><dt>Proposed Legal Entity</dt><dd>Clift Private Limited</dd></div>
                <div><dt>Business Structure</dt><dd>Private Limited Company (Incorporation Proposed)</dd></div>
                <div><dt>Location</dt><dd>Vadodara, Gujarat, India</dd></div>
                <div><dt>Effective Date</dt><dd>[Date of publication]</dd></div>
              </dl>
            </header>

            {sections.map((section) => (
              <section className="terms-section" id={section.id} key={section.id}>
                <h2><span>{section.number}</span>{section.title}</h2>
                <div className="terms-section-content">{section.content}</div>
              </section>
            ))}
          </article>
        </div>
      </main>
      <Footer />
    </div>
  );
}

export default TermsAndConditionsPage;
