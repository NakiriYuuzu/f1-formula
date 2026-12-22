/**
 * Whom the geographic data comes from, for the credits screen and for public/geo/CREDITS.txt.
 * The licences ask for these notices word for word, so they stay in their own language. No DOM.
 */
import surveys from './surveys.json';

export interface GeoCredit {
  /** For the screen. */
  title: string;
  /** For the text file, with the files it is about. */
  heading: string;
  notices: string[];
}

export const GEO_CREDITS: GeoCredit[] = [
  {
    title: '地形',
    heading: 'Terrain (near.bin.gz, far.bin.gz)',
    notices: [
      'Produced using Copernicus WorldDEM-30 © DLR e.V. 2010-2014 and © Airbus Defence and Space GmbH 2014-2018 provided under COPERNICUS by the European Union and ESA; all rights reserved.',
      'The organisations in charge of the Copernicus programme by law or by delegation do not incur any liability for any use of the Copernicus WorldDEM-30.',
      'National surveys and GLO-30 as tiles from Mapterhorn, https://mapterhorn.com/attribution. Resampled to 10 m and 80 m, water levelled, buildings and trees filtered out of GLO-30. src/geo/meta.json names the surveys behind each circuit.',
      ...Object.values(surveys).map(({ credit, licence, url }) => `${credit}. ${licence}. ${url}`),
    ],
  },
  {
    title: '地表分類',
    heading: 'Land cover (cover.bin.gz)',
    notices: [
      '© ESA WorldCover project 2021 / Contains modified Copernicus Sentinel data (2021) processed by ESA WorldCover consortium. CC BY 4.0. https://esa-worldcover.org/',
      'Classes merged; water redrawn from the map data.',
    ],
  },
  {
    title: '樹冠高度',
    heading: 'Canopy height (canopy.bin.gz)',
    notices: [
      'High Resolution Canopy Height Maps v2, Meta and World Resources Institute (WRI). CC BY 4.0. https://registry.opendata.aws/dataforgood-fb-forests/',
      'Resampled; buildings and water removed.',
    ],
  },
  {
    title: '建築、水域與道路',
    heading: 'Buildings, water and roads (buildings.bin.gz, water.json, roads.json)',
    notices: [
      '© OpenStreetMap contributors, https://www.openstreetmap.org/copyright, and Overture Maps Foundation, https://overturemaps.org/',
      'Overture also holds Microsoft Global ML Building Footprints (ODbL), Google Open Buildings (CC BY 4.0), roads from TomTom (ODbL), buildings from Esri Community Maps contributors (CC BY 4.0) and from BTN 2024 ign.es (CC BY 4.0), East Asian buildings by Qian Shi et al. (CC BY 4.0, https://doi.org/10.5281/zenodo.8174931), and heights from USGS lidar (public domain). https://docs.overturemaps.org/attribution/',
      'These three files are derived databases available under the Open Database License 1.0 (ODbL), https://opendatacommons.org/licenses/odbl/1-0/, and are distributed in full in this directory.',
    ],
  },
  {
    title: '建築高度',
    heading: 'Building heights where the map has none (buildings.bin.gz)',
    notices: [
      "Institut national de l'information géographique et forestière (IGN), LiDAR HD. Licence Ouverte / Open Licence 2.0. https://geoservices.ign.fr/lidarhd",
      'Google Research, Open Buildings 2.5D Temporal Dataset, 2023. CC BY 4.0 or ODbL 1.0. https://sites.research.google/gr/open-buildings/temporal/',
      'Che, Y. et al. (2024), 3D-GloBFP: the first global three-dimensional building footprint dataset, Earth System Science Data 16, 5357-5374. CC BY 4.0. https://doi.org/10.5281/zenodo.15487037',
      'Single landmarks from Wikidata (CC0) and the pages named in tools/supernova/landmarks.json.',
      'The models are scaled to the mapped heights around them. All other heights are estimates, marked as such in the file.',
    ],
  },
  {
    title: '地面影像',
    heading: 'Ground colour (ground.webp)',
    notices: ['Contains modified Copernicus Sentinel data 2025. Sentinel-2 cloudless mosaic of July to September 2025 from the Copernicus Data Space Ecosystem, as tiles from Mapterhorn.'],
  },
];

/** The whole of public/geo/CREDITS.txt. bake-geo.py writes it. */
export const geoCreditsText = () => [
  'Terrain, land cover, buildings, water and roads around each circuit, written by tools/supernova/bake-geo.py from src/geo/credits.ts.',
  ...GEO_CREDITS.map(({ heading, notices }) => [heading, ...notices.map(notice => `- ${notice}`)].join('\n')),
].join('\n\n') + '\n';
