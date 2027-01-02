import { useEffect, useRef, useState } from 'react';
import { CaretLeft, CaretRight, Drop, MagnifyingGlass, Wind, X } from '@phosphor-icons/react';
import { useReducedMotion } from 'motion/react';
import type { AppSettings, City, Weather } from '@shared/types';
import { airQuality, formatHour, formatTemperature, weatherLook } from '@renderer/utils/weather';
import { getAppSettings, getWeather, searchCities, updateAppSettings } from '../../tauriBridge';
import { CardButton } from './ControlCard';
import { TopButton, useEscape } from './TileParts';
import type { BigLook } from './tileList';
import { WeatherIcon } from './WeatherIcon';

const FRESH_MS = 10 * 60_000;
/** Without a connection the last weather still counts for a while. */
const USABLE_MS = 2 * 60 * 60_000;
const TYPING_MS = 250;

// Kept while the island is closed, so it never opens empty.
let last: { place: string; at: number; weather: Weather } | null = null;
const placeOf = (city: City) => `${city.latitude},${city.longitude}`;
const known = (city: City | null) =>
  city && last?.place === placeOf(city) && Date.now() - last.at < USABLE_MS ? last.weather : null;

/** Asks for the weather unless the last answer is still fresh. False if there is none to show. */
export async function readWeather(city: City): Promise<boolean> {
  const place = placeOf(city);
  if (last?.place !== place || Date.now() - last.at > FRESH_MS) {
    const weather = await getWeather(city).catch(() => null);
    if (weather) last = { place, at: Date.now(), weather };
  }
  return known(city) !== null;
}

interface WeatherTileProps {
  active: boolean;
  settings: AppSettings;
  look: BigLook;
  /** Where the tile is while it is not open, as the open one is larger. */
  place: React.CSSProperties;
  /** Over the whole control center. */
  wide: boolean;
  onWide: (wide: boolean) => void;
  onInputFocusChange: (focused: boolean) => void;
}

export function WeatherTile({ active, settings, look, place, wide, onWide, onInputFocusChange }: WeatherTileProps) {
  const { weatherCity: city, temperatureUnit: unit } = settings;
  const long = settings.islandShape === 'length';
  const still = useReducedMotion();
  const [failed, setFailed] = useState(false);
  const [, draw] = useState(0);
  const [searching, setSearching] = useState(false);
  if (searching && !wide) setSearching(false); // left by changing the tab
  const weather = known(city);

  const there = city && placeOf(city);
  const load = async () => {
    if (!city) return;
    setFailed(false);
    setFailed(!(await readWeather(city)));
    draw((n) => n + 1);
  };
  const loadRef = useRef(load);
  loadRef.current = load;
  useEffect(() => {
    if (!active || !there) return;
    void loadRef.current();
    const timer = setInterval(() => void loadRef.current(), 60_000);
    return () => clearInterval(timer);
  }, [active, there]);

  const close = () => onWide(false);
  useEscape(wide, close);

  const choose = async (weatherCity: City) => {
    await updateAppSettings({ ...(await getAppSettings()), weatherCity }).catch(() => {});
    close();
  };

  return (
    <>
      <div
        className="control-part absolute"
        style={place}
        data-gone={wide || undefined}
        inert={wide}
      >
        <button
          type="button"
          aria-label={city ? `Weather in ${city.name}, show the next hours` : 'Choose your city'}
          onClick={() => onWide(true)}
          style={{ transform: 'none' }}
          className="absolute inset-0 w-full cursor-pointer rounded-[inherit] border-0 bg-transparent p-0"
        />
        <div className="pointer-events-none absolute inset-0 flex flex-col items-center">
          {look !== 'l' ? (
            <Little look={look} city={city} weather={weather} failed={failed} moving={active && !wide && !still} settings={settings} />
          ) : !city ? (
            <div className="flex flex-1 flex-col items-center justify-center gap-2 pb-2">
              <WeatherIcon code={2} day moving={active && !wide && !still} size={long ? 88 : 124} />
              <span className="flex items-center gap-1.5 text-[13px] font-semibold text-white/95">
                <MagnifyingGlass size={14} weight="bold" aria-hidden="true" />
                Choose your city
              </span>
            </div>
          ) : (
            <>
              <p className="relative z-10 m-0 mt-3 w-full truncate px-3.5 text-[13px] font-semibold leading-4 tracking-[-0.01em] text-white/95">
                {city.name}
              </p>
              {weather ? (
                <>
                  <span className="contents long:absolute long:right-1 long:top-3.5 long:block">
                    <WeatherIcon {...weather} moving={active && !wide && !still} size={long ? 118 : 140} />
                  </span>
                  <span className="tabular-nums-tight text-[32px] font-semibold leading-10 tracking-[-0.03em] text-white/95 long:absolute long:bottom-[26px] long:left-3.5">
                    {formatTemperature(weather.temperature, unit)}
                  </span>
                  {long && (
                    <span className="absolute inset-x-3.5 bottom-3 truncate text-[11.5px] font-medium leading-4 text-white/60">
                      {weatherLook(weather.code, weather.day).text}
                    </span>
                  )}
                </>
              ) : (
                <div className="pointer-events-auto flex flex-1 flex-col items-center justify-center gap-3 pb-4 text-[12px] font-medium text-white/60">
                  {failed ? 'No connection' : 'Loading…'}
                  {failed && <CardButton onClick={() => void load()}>Try again</CardButton>}
                </div>
              )}
            </>
          )}
        </div>
      </div>

      <div
        className="control-part absolute right-0 top-0 h-[216px] w-[408px] long:h-[144px] long:w-[640px]"
        data-gone={!wide || undefined}
        inert={!wide}
      >
        {wide && (searching || !city) ? (
          <CitySearch
            onChoose={(next) => void choose(next)}
            onClose={() => (city ? setSearching(false) : close())}
            onInputFocusChange={onInputFocusChange}
          />
        ) : (
          city && (
            <>
              <div className="absolute inset-x-0 top-2 flex h-7 items-center gap-1 pl-3.5 pr-2 long:top-1.5">
                <p className="m-0 min-w-0 flex-1 truncate text-[13px] font-semibold tracking-[-0.01em] text-white/95">
                  {city.name}
                  {weather && (
                    <span className="ml-2 font-medium text-white/60">
                      {formatTemperature(weather.temperature, unit)}{' '}
                      {weatherLook(weather.code, weather.day).text}
                    </span>
                  )}
                </p>
                <TopButton label="Change city" onClick={() => setSearching(true)}>
                  <MagnifyingGlass size={15} weight="bold" aria-hidden="true" />
                </TopButton>
                <TopButton label="Close" onClick={close}>
                  <X size={15} weight="bold" aria-hidden="true" />
                </TopButton>
              </div>
              {weather ? (
                <>
                  <Hours weather={weather} settings={settings} />
                  <div className="absolute inset-x-3 bottom-3 flex h-11 items-stretch gap-2 long:left-auto long:h-[92px] long:w-[144px] long:flex-col">
                    <Fact icon={<Drop size={20} weight="fill" color="#5CB0FF" aria-hidden="true" />} name="Rain today">
                      {weather.rain === null ? 'Unknown' : `${weather.rain}%`}
                    </Fact>
                    <Fact icon={<Wind size={20} weight="bold" aria-hidden="true" />} name="AQI">
                      {weather.aqi === null ? (
                        'Unknown'
                      ) : (
                        <>
                          {weather.aqi}{' '}
                          <span style={{ color: airQuality(weather.aqi).color }}>
                            {airQuality(weather.aqi).text}
                          </span>
                        </>
                      )}
                    </Fact>
                  </div>
                </>
              ) : (
                <div className="absolute inset-0 flex items-center justify-center text-[12px] font-medium text-white/60">
                  {failed ? 'No connection' : 'Loading…'}
                </div>
              )}
            </>
          )
        )}
      </div>
    </>
  );
}

/** The two smaller sizes of the tile. */
function Little({
  look,
  city,
  weather,
  failed,
  moving,
  settings,
}: {
  look: BigLook;
  city: City | null;
  weather: Weather | null;
  failed: boolean;
  moving: boolean;
  settings: AppSettings;
}) {
  const long = settings.islandShape === 'length';
  const picture = (size: number) => (
    <WeatherIcon code={weather?.code ?? 2} day={weather?.day ?? true} moving={moving} size={size} />
  );
  const temperature = weather && formatTemperature(weather.temperature, settings.temperatureUnit);
  const wait = !city ? 'Choose city' : failed ? 'Offline' : 'Loading…';
  if (look === 's') {
    return (
      <div className="flex h-full w-full flex-col items-center justify-between px-1.5 pb-2 pt-1">
        {picture(long ? 78 : 60)}
        <span className="w-full text-center">
          {temperature ? (
            <span className="tabular-nums-tight block text-[19px] font-semibold leading-6 tracking-[-0.03em] text-white/95">
              {temperature}
            </span>
          ) : (
            <span className="block text-[11.5px] font-medium leading-6 text-white/75">{wait}</span>
          )}
          {long && city && (
            <span className="block truncate text-[11.5px] font-medium leading-4 text-white/60">{city.name}</span>
          )}
        </span>
      </div>
    );
  }
  return (
    <>
      <span className="absolute right-1.5 top-1.5">{picture(92)}</span>
      <p className="absolute left-3.5 top-3 m-0 max-w-[92px] truncate text-[13px] font-semibold leading-4 tracking-[-0.01em] text-white/95">
        {city?.name ?? 'Weather'}
      </p>
      <span className="tabular-nums-tight absolute bottom-[27px] left-3.5 text-[28px] font-semibold leading-8 tracking-[-0.03em] text-white/95">
        {temperature}
      </span>
      <span className="absolute bottom-3 left-3.5 max-w-[96px] truncate text-[11.5px] font-medium leading-4 text-white/60">
        {weather ? weatherLook(weather.code, weather.day).text : wait}
      </span>
    </>
  );
}

function Fact({ icon, name, children }: { icon: React.ReactNode; name: string; children: React.ReactNode }) {
  return (
    <div className="flex min-w-0 flex-1 items-center gap-2 rounded-[14px] bg-white/[0.08] px-2.5 text-white/85">
      {icon}
      <span className="min-w-0">
        <span className="block text-[10.5px] font-medium leading-[1.3] text-white/60">{name}</span>
        <span className="tabular-nums-tight block truncate text-[13px] font-semibold leading-[1.3] text-white/95">
          {children}
        </span>
      </span>
    </div>
  );
}

/** The next 24 hours. Moves sideways only. */
function Hours({ weather, settings }: { weather: Weather; settings: AppSettings }) {
  const row = useRef<HTMLDivElement | null>(null);
  const [ends, setEnds] = useState({ left: false, right: true });
  const look = () => {
    const el = row.current;
    if (!el) return;
    const left = el.scrollLeft > 4;
    const right = el.scrollLeft < el.scrollWidth - el.clientWidth - 4;
    setEnds((now) => (now.left === left && now.right === right ? now : { left, right }));
  };
  const move = (by: number) => row.current?.scrollBy({ left: by * 290, behavior: 'smooth' });

  return (
    <div className="absolute inset-x-0 top-10 h-[108px] long:right-[156px] long:top-9 long:h-[100px]">
      <div
        ref={row}
        onScroll={look}
        tabIndex={0}
        role="list"
        aria-label="Next 24 hours"
        data-left={ends.left || undefined}
        data-right={ends.right || undefined}
        className="weather-hours flex h-full items-center overflow-x-auto overflow-y-hidden px-3"
      >
        {weather.hours.map((hour, i) => (
          <div key={hour.time} role="listitem" className="flex w-[58px] shrink-0 flex-col items-center gap-[3px] long:w-[54px]">
            <span className="text-[11px] font-medium leading-4 text-white/65">
              {i === 0 ? 'Now' : formatHour(hour.time, settings.clockFormat)}
            </span>
            <WeatherIcon {...hour} moving={false} size={settings.islandShape === 'length' ? 46 : 50} />
            <span className="tabular-nums-tight text-[13px] font-semibold leading-4 text-white/95">
              {formatTemperature(hour.temperature, settings.temperatureUnit).slice(0, -1)}
            </span>
          </div>
        ))}
      </div>
      {ends.left && (
        <button type="button" aria-label="Earlier" onClick={() => move(-1)} className="weather-arrow left-2">
          <CaretLeft size={13} weight="bold" aria-hidden="true" />
        </button>
      )}
      {ends.right && (
        <button type="button" aria-label="Later" onClick={() => move(1)} className="weather-arrow right-2">
          <CaretRight size={13} weight="bold" aria-hidden="true" />
        </button>
      )}
    </div>
  );
}

function CitySearch({
  onChoose,
  onClose,
  onInputFocusChange,
}: {
  onChoose: (city: City) => void;
  onClose: () => void;
  onInputFocusChange: (focused: boolean) => void;
}) {
  const [name, setName] = useState('');
  /** Null while nothing was asked for. */
  const [cities, setCities] = useState<City[] | 'failed' | null>(null);
  const wanted = name.trim();
  useEffect(() => {
    if (wanted.length < 2) return setCities(null);
    let live = true;
    const timer = setTimeout(() => {
      void searchCities(wanted)
        .catch(() => 'failed' as const)
        .then((found) => live && setCities(found));
    }, TYPING_MS);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [wanted]);
  useEffect(() => () => onInputFocusChange(false), []);

  return (
    <div className="absolute inset-0 flex flex-col p-3">
      <div className="flex shrink-0 items-center gap-1.5">
        <label className="flex h-9 min-w-0 flex-1 items-center gap-2 rounded-full bg-white/[0.1] px-3 text-white/70">
          <MagnifyingGlass size={15} weight="bold" aria-hidden="true" />
          <input
            autoFocus
            value={name}
            placeholder="Search your city"
            aria-label="City"
            spellCheck={false}
            maxLength={80}
            onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && Array.isArray(cities) && cities[0]) onChoose(cities[0]);
            }}
            onFocus={() => onInputFocusChange(true)}
            onBlur={() => onInputFocusChange(false)}
            className="h-full min-w-0 flex-1 border-0 bg-transparent p-0 text-[13px] font-medium text-white/95 outline-none"
          />
        </label>
        <TopButton label="Close" onClick={onClose}>
          <X size={15} weight="bold" aria-hidden="true" />
        </TopButton>
      </div>
      {Array.isArray(cities) && cities.length > 0 ? (
        <div className="island-scroll control-rows mt-1.5 min-h-0 flex-1 overflow-y-auto pb-3">
          {cities.map((city) => (
            <button
              key={placeOf(city)}
              type="button"
              onClick={() => onChoose(city)}
              className="block h-9 w-full cursor-pointer truncate rounded-[12px] border-0 bg-transparent px-3 text-left text-[12.5px] font-medium text-white/95 hover:bg-white/[0.08]"
            >
              {city.name}
              <span className="text-white/60">
                {[city.region, city.country].filter((part) => part).map((part) => `, ${part}`)}
              </span>
            </button>
          ))}
        </div>
      ) : (
        <p role="status" className="m-0 flex flex-1 items-center justify-center pb-6 text-[12px] font-medium text-white/60">
          {cities === 'failed' ? 'No connection. Try again in a moment.' : cities && 'No city found.'}
        </p>
      )}
    </div>
  );
}
