import { useEffect, useState } from 'react';
import { HomeNextSection } from '../components/HomeHeroActions';
import glade from './world-memorial-glade.jpg';
import progress from './tutorial/team-progress.png';
import street from './tutorial/world-street.jpg';
import balloon from './tutorial/world-balloon.jpg';
import { ChatCard, ChatParticipantAvatar, getChatCardBubbleClass } from '@aglit-ai/runtime-ui/homepage-demo';
import map from './tutorial/earth-map.jpg';
import reef from './tutorial/great-barrier-reef.jpg';
import orbit from './tutorial/orbit.jpg';
import task from './tutorial/berkeley-task.jpg';
import project from './tutorial/world-project.jpg';
import artist from './tutorial/artist.jpg';
import reviewer from './tutorial/reviewer.jpg';
import euclid from './tutorial/euclid.jpg';
import frontage from './tutorial/frontage.jpg';
import './HomeTutorial.css';

const world = 'https://github.com/Aglit-AI/world';
const prompts = world + '/blob/main/skills/world-district/ONE-SHOT.md';

const scenes = [
  { name: 'Campus map', src: map, caption: 'Find a landmark on the Berkeley map' },
  { name: 'Street level', src: glade, caption: 'Walk across Memorial Glade toward Sather Tower' },
  { name: 'Underwater', src: reef, caption: 'Dive among the corals of the Great Barrier Reef' },
  { name: 'Orbit', src: orbit, caption: 'Look back at Earth from orbit' },
];

function WorldGallery() {
  const [scene, select] = useState(scenes[0]);
  return (
    <figure className="world-panorama">
      <div role="group" aria-label="Aglit World screenshots">
        {scenes.map(item => <button type="button" key={item.name} aria-pressed={scene === item}
          onClick={() => select(item)}>{item.name}</button>)}
      </div>
      <a href={scene.src} target="_blank" rel="noopener noreferrer">
        <img src={scene.src} width={1440} height={900} loading="lazy" alt={scene.caption} />
      </a>
      <figcaption><span aria-live="polite">{scene.caption}</span><a href="https://world.aglit.ai/">Explore Aglit World ↗</a></figcaption>
    </figure>
  );
}

const roles = [
  { name: 'Building artist', image: artist, link: '#artist', instruction: 'Give the artist one building. Ask for a continuous walk from the sidewalk through the front door and back out.' },
  { name: 'Independent reviewer', image: reviewer, link: '#independent-reviewer', instruction: 'Give a second agent the same route. Ask it to walk through every room and report the first place it gets stuck.' },
];

function WorldBriefs() {
  const [role, select] = useState(roles[0]);
  return (
    <div className="world-panorama world-roles" id="world-tasks">
      <h3>Give each agent a role</h3>
      <p>While one computer worked on Derby Street, another could tackle Weill Hall. Each agent had a separate assignment and access to the <a href="/docs/#shared-project-folders">same project files</a>.</p>
      <div role="group" aria-label="World task templates">
        {roles.map(item => <button type="button" key={item.name} aria-pressed={role === item} onClick={() => select(item)}>{item.name}</button>)}
      </div>
      <figure>
        <a href={role.image} target="_blank" rel="noopener noreferrer"><img width={1080} height={147} src={role.image} loading="lazy" alt={role.name + ' prompt excerpt in the Aglit task editor'} /></a>
        <figcaption>Template excerpt in Aglit <a href={prompts + role.link}>Read the full template on GitHub ↗</a></figcaption>
      </figure>
      <p aria-live="polite">{role.instruction}</p>
    </div>
  );
}

const fixes = [
  { name: 'Map', agent: 'Mike', device: 'MacBook Pro', image: map, request: 'The Sather Tower pin drops me behind the building. Move it to the entrance.', working: 'I’m comparing the map pin with the entrance coordinates.', result: 'The pin now leads to the front steps. I checked it from the campus map.' },
  { name: 'Doors', agent: 'Iris', device: 'Windows PC', image: glade, request: 'I get stuck walking out of the library. Clear the doorway.', working: 'I found a collision box across the threshold. I’m adjusting it now.', result: 'I walked through the entrance in both directions without getting stuck.' },
  { name: 'Flight', agent: 'Milly', device: 'Mac mini', image: balloon, request: 'The balloon controls disappear when I step into the basket. Keep them visible.', working: 'I’m checking where the pilot prompt switches off.', result: 'The prompt stays visible in the basket and clears when you step out.' },
];

function WorldChats() {
  const [active, select] = useState(0);
  const [run, start] = useState(0);
  const [done, finish] = useState(0);
  useEffect(() => {
    if (!run) return;
    const timers = fixes.map((_, index) => window.setTimeout(() => finish(index + 1), 4000 + index * 2000));
    return () => timers.forEach(timer => window.clearTimeout(timer));
  }, [run]);
  const running = run > 0 && done < fixes.length;
  const status = (index: number) => !run ? 'Ready' : index < done ? 'Fixed' : 'Working';
  return (
    <section id="world-chats" aria-labelledby="world-chats-title" className="world-chats">
      <h3 id="world-chats-title">Three fixes at once</h3>
      <p>Open a chat for each feature and assign it to a different computer. In this demo, you can follow one fix while the other two keep moving.</p>
      <button type="button" className="world-run" disabled={running} onClick={event => {
        finish(0);
        start(run + 1);
        if (window.matchMedia("(max-width: 850px)").matches) event.currentTarget.scrollIntoView({ block: "start" });
      }}>
        {running ? `${fixes.length - done} working · ${done} fixed` : run ? 'Replay demo' : 'Start all three chats'}
      </button>
      <div className="world-switch" role="group" aria-label="Choose a feature chat">
        {fixes.map((fix, i) => <button type="button" key={fix.name} aria-pressed={active === i} onClick={() => select(i)}>
          {fix.name}<small>{status(i)}</small>
        </button>)}
      </div>
      <div className="world-threads aglit-remote-chat-light-theme">
        {fixes.map((fix, i) => (
          <article key={fix.name} data-active={active === i} className="aglit-web-mini-chat" aria-label={fix.name + ' example chat'}>
            <div className="world-thread-head">
              <ChatParticipantAvatar name={fix.agent} compact />
              <div><strong>{fix.agent} · {fix.name}</strong><small>{fix.device}</small></div>
              <small data-state={status(i)}>{status(i)}</small>
            </div>
            <img loading="lazy" src={fix.image} alt={fix.name + ' in Aglit World'} />
            <div className="world-messages">
              <ChatCard kind="user" className={getChatCardBubbleClass('user')}>{fix.request}</ChatCard>
              <div aria-live="polite">{run > 0 && <ChatCard kind="reply" className={getChatCardBubbleClass('reply')}>
                <strong>{fix.agent}</strong> {i < done ? fix.result : fix.working}
              </ChatCard>}</div>
            </div>
          </article>
        ))}
      </div>
    </section>
  );
}

export function HomeTutorial() {
  // Keep deep links aligned when the lazy feature tour above finishes loading.
  useEffect(() => {
    const hash = location.hash;
    if (!['#tutorial', '#aglit-world', '#project-control', '#world-tasks', '#world-control', '#world-chats'].includes(hash)) return;
    const observer = new ResizeObserver(() => {
      if (location.hash === hash) document.getElementById(hash.slice(1))?.scrollIntoView({ behavior: 'instant' });
    });
    observer.observe(document.body);
    const events = ['wheel', 'touchstart', 'pointerdown', 'keydown'] as const;
    const stop = () => {
      observer.disconnect();
      clearTimeout(timer);
      events.forEach(event => window.removeEventListener(event, stop));
    };
    const timer = window.setTimeout(stop, 5000);
    events.forEach(event => window.addEventListener(event, stop, { passive: true }));
    return stop;
  }, []);

  return (
    <>
    <section className="home-lower world-story" id="tutorial" aria-labelledby="tutorial-title">
      <header id="aglit-world">
        <span>Tutorial</span>
        <h2 id="tutorial-title">How we built Aglit World with seven old computers</h2>
        <p>We wanted to recreate Earth as it is, down to the doors you can walk through. We connected seven old computers with Aglit and put Claude, Codex, Grok and Gemini to work on the same 3D world.</p>
      </header>
      <WorldGallery />
      <div className="world-assignment">
        <div>
          <h3>From a map to an assignment</h3>
          <p>Press <kbd>M</kbd> in World and find Berkeley. Pick a block you know. Which buildings would you need to recognize it from the sidewalk?</p>
          <p>We gave each group of buildings its own task in Aglit. The numbers in this title identify three buildings so agents on different computers can tell exactly which ones to work on.</p>
        </div>
        <figure>
          <a href={task} target="_blank" rel="noopener noreferrer"><img src={task} width={894} height={520} loading="lazy" alt="Aglit Task settings for a scheduled Berkeley building assignment" /></a>
          <figcaption>Task settings for Berkeley assignment EFTO-4755</figcaption>
        </figure>
      </div>
      <WorldBriefs />
      <div className="world-dispatch">
        <div>
          <h3>What the agents received</h3>
          <p>On Euclid Avenue, the artist had to match the roofline, windows and recessed entrances in street photos. A nearby assignment went down to the hedges, fences and garden paths.</p>
          <figure>
            <a href={euclid} target="_blank" rel="noopener noreferrer"><img src={euclid} width={840} height={246} alt="Euclid Avenue facade and entrance instructions in Aglit" loading="lazy" /></a>
          </figure>
          <figure>
            <a href={frontage} target="_blank" rel="noopener noreferrer"><img src={frontage} width={840} height={245} alt="Berkeley task instructions for matching landscaping and walkable paths" loading="lazy" /></a>
          </figure>
          <h3>Follow the work from your phone</h3>
          <p>When Mike checked the footprints of two houses on Derby Street, Aglit sent a notification. Eglit’s update included a view of the elevated walkway at Weill Hall. We could see what changed without opening every agent’s chat.</p>
        </div>
        <figure>
          <div className="world-notifications"><img src={progress} loading="lazy" width={771} height={1858} alt="Berkeley task notifications from Miki, Mike, Eglit and Iris with results and image previews" /></div>
          <figcaption>Building updates from Berkeley</figcaption>
        </figure>
      </div>
      <WorldChats />
      <div className="world-review" id="world-control">
        <h3>Walk the route yourself</h3>
        <p>A screenshot can show you a door. To find out if it opens, take control of the agent’s computer from your phone or desktop. Walk in from the street, turn around and walk back out. If you get stuck, send the agent the exact spot to fix.</p>
        <div className="world-live">
          <figure>
            <a href={street} target="_blank" rel="noopener noreferrer"><img loading="lazy" width={561} height={430} src={street} alt="World at street level with the remote MacBook Pro controls in Aglit" /></a>
            <figcaption>Desktop Console · Street-level review</figcaption>
          </figure>
          <div>
            <figure>
              <a href={balloon} target="_blank" rel="noopener noreferrer"><img loading="lazy" width={891} height={393} src={balloon} alt="Pilot balloon prompt in Göreme with Aglit’s controls over the live stream" /></a>
              <figcaption>Desktop Console · Cappadocia balloon ride</figcaption>
            </figure>
          </div>
        </div>
        <p>Ready to build your own block? <a href={world + '#run-locally'}>Run World locally</a>, press <kbd>M</kbd> and search for Berkeley. Once your route works, <a href="#tour-swarm">sync the swarm’s changes</a> and <a href="#pipelines">try a release pipeline</a>.</p>
        <a className="world-source" href={world}>View Aglit World on GitHub ↗</a>
      </div>
      <HomeNextSection id="project-control" label="Project control" />
    </section>
    <section className="home-lower world-story world-project" id="project-control" aria-labelledby="project-title">
      <header>
        <span>Project control</span>
        <h2 id="project-title">Bring the work together</h2>
        <p>Open Projects in Aglit, choose World and select Review. Synchronize brings the latest changes together for review. Check the work before choosing Merge All.</p>
      </header>
      <figure>
        <a href={project} target="_blank" rel="noopener noreferrer"><img loading="lazy" src={project} width={1148} height={301} alt="World project in Aglit with Review selected, showing Synchronize and Merge All" /></a>
        <figcaption>World in Aglit Projects <a href="#pipelines">Explore the release pipeline →</a></figcaption>
      </figure>
      <HomeNextSection id="relay" label="What the relay sees" />
    </section>
    </>
  );
}
