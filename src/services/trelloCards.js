require('dotenv').config();
const axios = require('axios');
const xml2js = require('xml2js');
const fs = require('fs');
const path = require('path');

const bggApiToken = process.env.BGG_API_TOKEN;

// Constants
const cacheDir = './public/gameCache'; // Subdirectory for cache files
const FALLBACK_IMAGE_URL = 'https://boardgamegeek.com/image/1657689';
const DAY_MS = 24 * 60 * 60 * 1000;

// Older games' ratings/rank move much less than recently published ones, so
// tolerate a longer stale window the older a game is.
function getCacheDurationMs(yearPublished) {
    const currentYear = new Date().getFullYear();
    const gameYear = parseInt(yearPublished, 10);
    const ageYears = Number.isFinite(gameYear) ? currentYear - gameYear : 0;

    if (ageYears <= 1) return 30 * DAY_MS;
    if (ageYears <= 4) return 90 * DAY_MS;
    return 365 * DAY_MS;
}

// Reads a game's cache file (no network call) and reports whether it's due
// for a refresh, for use when prioritizing a batch refresh.
function getGameDetailsCacheStatus(bggGameId) {
    const cacheFilePath = path.join(cacheDir, `${bggGameId}.json`);
    if (!fs.existsSync(cacheFilePath)) {
        return { cached: false, stale: true, cacheTimestamp: null, type: null };
    }

    const cacheData = JSON.parse(fs.readFileSync(cacheFilePath, 'utf8'));
    const cacheTimestamp = new Date(cacheData.timestamp).getTime();
    const cacheDuration = getCacheDurationMs(cacheData.gameDetails?.yearPublished);
    const stale = Date.now() - cacheTimestamp >= cacheDuration;
    return { cached: true, stale, cacheTimestamp, type: cacheData.gameDetails?.type || null };
}

//BGG FUNCTIONS
//function to load game details for bggGameId from a json file.  If not available or old, pull from BGG API
async function getGameDetails(bggGameId, progress) {
    const cacheFilePath = path.join(cacheDir, `${bggGameId}.json`);
    // Check if the cache file exists and is still valid
    if (fs.existsSync(cacheFilePath)) {
        const cacheData = JSON.parse(fs.readFileSync(cacheFilePath, 'utf8'));
        const cacheTimestamp = new Date(cacheData.timestamp).getTime();
        const cacheDuration = getCacheDurationMs(cacheData.gameDetails?.yearPublished);
        if (Date.now() - cacheTimestamp < cacheDuration) {
            // Cache is valid, return the cached data
            return { data: cacheData.gameDetails, error: null };
        }
    }

    // Query the BGG API for game details
    try {
        const progressText = progress ? ` (${progress.index} of ${progress.total})` : '';
        console.log(`Retrieving Game ID:${bggGameId}${progressText}`);
            await wait(2000); // wait 1 seconds before moving on to the next game
        const response = await axios.get(`https://boardgamegeek.com/xmlapi2/thing?id=${bggGameId}&stats=1&videos=1`, {
            headers: bggApiToken ? { Authorization: `Bearer ${bggApiToken}` } : {}
        });
        const result = await xml2js.parseStringPromise(response.data);
        const game = result.items.item[0];
        const gameName = Array.isArray(game.name) ? game.name[0].$.value : game.name.$.value;
        let bestAtCount = null;
        try {
            // Access <poll-summary> and get <result name="bestwith">
            const pollSummary = game['poll-summary']?.find(poll => poll.$.name === 'suggested_numplayers');
            if (pollSummary) {
                const bestAtResult = pollSummary.result.find(res => res.$.name === 'bestwith');
                if (bestAtResult && bestAtResult.$.value) {
                    // Extract all numbers (e.g., "2, 4") and convert to integers
                    bestAtCount = bestAtResult.$.value.match(/\d+/g).map(Number);
                }
            }
        } catch (err) {
            bestAtCount = null; // Set to null if any error occurs while parsing
        }
		
		// Find the board game rank specifically in the ranks section
		const ranking = game.statistics[0].ratings[0].ranks[0].rank.find(rank => rank.$.name === 'boardgame');
		const boardGameRank = ranking ? ranking.$.value : 'N/A';
		
// Extract mechanics, categories, and designers from the <link> elements
const mechanics = [];
const categories = [];
const designers = [];

if (Array.isArray(game.link)) {
    game.link.forEach(link => {
        switch (link.$.type) {
            case 'boardgamemechanic':
                mechanics.push(link.$.value);
                break;
            case 'boardgamecategory':
                categories.push(link.$.value);
                break;
            case 'boardgamedesigner':
                designers.push(link.$.value);
                break;
        }
    });
}
	
		//set all game detail values
		const gameDetails = {
			id: bggGameId,
			name: gameName || 'Error',
			type: game.$?.type || 'Error',
			description: game.description?.[0] || 'Error',
			image: game.image?.[0] || FALLBACK_IMAGE_URL,
			thumbnail: game.thumbnail?.[0] || FALLBACK_IMAGE_URL,
			link: `https://boardgamegeek.com/thing/${bggGameId}`,
			minPlayers: game.minplayers?.[0]?.$.value || 'Error',
			maxPlayers: game.maxplayers?.[0]?.$.value || 'N/A',
			yearPublished: game.yearpublished?.[0]?.$.value || 'N/A',
			playingTime: game.playingtime?.[0]?.$.value || 'N/A',
			minPlayingTime: game.minplaytime?.[0]?.$.value || 'N/A',
			maxPlayingTime: game.maxplaytime?.[0]?.$.value || 'N/A',
			bestAtCount: bestAtCount,
			averageRating: game.statistics?.[0]?.ratings?.[0]?.average?.[0]?.$.value || 'N/A',
			averageWeight: game.statistics?.[0]?.ratings?.[0]?.averageweight?.[0]?.$.value || 'N/A',
			boardGameRank: boardGameRank || 'N/A',
    mechanics: mechanics,   
    categories: categories, 
    designers: designers   
		};

        // Fallback: newest instructional video in the XML API's recent-videos list
        const xmlInstructional = game.videos?.[0]?.video?.find(v => v.$?.category === 'instructional');
        const xmlVideoLink = xmlInstructional?.$?.link?.replace(/^http:/, 'https:') || null;

        // Only store if there's no error
        if (gameDetails.name !== 'Error') {
            // Prefer BGG's top instructional video, then the link already cached, then the XML fallback
            const previousVideoLink = readCachedVideoLink(cacheFilePath);
            gameDetails.videoLink = (await getInstructionalVideoLink(bggGameId)) || previousVideoLink || xmlVideoLink;

            const cacheData = {
                timestamp: new Date().toISOString(),
                gameDetails: gameDetails
            };
            fs.writeFileSync(cacheFilePath, JSON.stringify(cacheData, null, 2));
        }

        return { data: gameDetails, error: null };
    } catch (error) {
        console.error(`Error fetching game details (${bggGameId}):`, error);
        return { data: null, error: bggGameId };
    }
}



//TRELLO FUNCTIONS
//function to grab trello lists that exist on the board (you could make this static
async function getTrelloLists(trelloToken) {
    try {
        const response = await axios.get(`https://api.trello.com/1/boards/${process.env.TRELLO_BOARD_ID}/lists`, {
            params: {
                key: process.env.TRELLO_KEY,
                token: trelloToken
            }
        });
        return response.data.filter(list => list.name.startsWith('Want') || list.name === 'Dreamland');
    } catch (error) {
        console.error('Error fetching Trello lists:', error);
    }
}


//function to create the card on the appropriate board and list, then add member and vote based on the user adding
//(also adds 'owned by' tag which is hardcoded, but could use collection data.)
async function createTrelloCard(listId, gameId, trelloToken) {
    const { data: gameDetails, error } = await getGameDetails(gameId);

    if (error) {
        console.error(`Failed to get game details for game ID: ${gameId}`);
        return;
    }
	
	// Video link is fetched and cached alongside the rest of the game
	// details in getGameDetails(); reuse it here instead of calling the
	// video API again.
	const videoLink = gameDetails.videoLink;

    try {
        const bestAtText = gameDetails.bestAtCount ? `, best:${gameDetails.bestAtCount}` : '';
        const cardTitle = `${gameDetails.name} (${gameDetails.minPlayers}-${gameDetails.maxPlayers}p${bestAtText})`;
        const response = await axios.post('https://api.trello.com/1/cards', {
            name: cardTitle,
            desc: gameDetails.description,
            idList: listId,
            key: process.env.TRELLO_KEY,
            token: trelloToken
        });

        const cardId = response.data.id;
        console.log(`Card created successfully with ID: ${cardId}`);
		
        const memberResponse = await axios.get(`https://api.trello.com/1/members/me`, {
            params: {
                key: process.env.TRELLO_KEY,
                token: trelloToken
            }
        });
        const memberId = memberResponse.data.id;
        console.log(`Retrieved memberID: ${memberId}`);
		
        await axios.post(`https://api.trello.com/1/cards/${cardId}/idMembers`, {
            value: memberId,
            key: process.env.TRELLO_KEY,
            token: trelloToken
        });
        console.log('Added member to the card.');
		
		await axios.post(`https://api.trello.com/1/cards/${cardId}/membersVoted`, {
			value: memberId,
			key: process.env.TRELLO_KEY,
			token: trelloToken
			});
		console.log('Voted on the card.');

        if (gameDetails.image) {
            await axios.post(`https://api.trello.com/1/cards/${cardId}/attachments`, {
                url: gameDetails.image,
                key: process.env.TRELLO_KEY,
                token: trelloToken
            });
            console.log('Cover image attached successfully.');
        }

        if (gameDetails.link) {
            await axios.post(`https://api.trello.com/1/cards/${cardId}/attachments`, {
                url: gameDetails.link,
                key: process.env.TRELLO_KEY,
                token: trelloToken
            });
            console.log('Game link attached successfully.');
        }
		
        if (videoLink) {
            await axios.post(`https://api.trello.com/1/cards/${cardId}/attachments`, {
                url: videoLink,
                key: process.env.TRELLO_KEY,
                token: trelloToken
            });
            console.log('Video link attached successfully.');
        }
			
		// Load BGG users from bggUsers.json to add labels
		const bggUsers = JSON.parse(fs.readFileSync('public/bggUsers.json', 'utf8'));

		// Check each user's collection for game ownership
		for (const user of bggUsers) {
			const sanitizedUserId = user.username.replace(/\s+/g, '_');
			const collectionFilePath = `public/gameCache/collectionCache_${sanitizedUserId}.json`;
      
			// Check if the user's collection file exists
			if (fs.existsSync(collectionFilePath)) {
				const collectionData = JSON.parse(fs.readFileSync(collectionFilePath, 'utf8'));

				// Check if the user owns the game
				const ownsGame = collectionData.games.some(game => game.id === gameId && game.status.own);
				if (ownsGame) {
				// Add a label for each owner
				const label = `Owned by ${user.name}`
				await axios.post(`https://api.trello.com/1/cards/${cardId}/labels`, {
					name: label,
					color: user.color,
					key: process.env.TRELLO_KEY,
					token: trelloToken
					});
				console.log(`Label '${label}' added to the card.`);
				}
			}
		}
		
    } catch (error) {
        console.error('Error creating Trello card:', error);
    }
}

// Returns the videoLink saved in a game's existing cache file, or null.
function readCachedVideoLink(cacheFilePath) {
    try {
        return JSON.parse(fs.readFileSync(cacheFilePath, 'utf8')).gameDetails?.videoLink || null;
    } catch {
        return null;
    }
}

/**
 * Function to get the instructional video link for a game by its BGG ID
 * @param {string} gameId - The BoardGameGeek game ID
 * @returns {Promise<string|null>} - The YouTube link to the instructional video or null if not found
 */
async function getInstructionalVideoLink(gameId) {
    try {
        // Request to BGG video API to retrieve video data
        const videoResponse = await axios.get('https://api.geekdo.com/api/video', {
            params: {
                objectid: gameId,
                objecttype: 'thing',
                gallery: 'instructional',
                sort: 'hot',
                showcount: 1
            }
        });

        // Most-recommended instructional video
        const instructionalVideo = videoResponse.data?.videos?.[0];
        if (instructionalVideo && instructionalVideo.videohost === "youtube" && instructionalVideo.extvideoid) {
            // Construct and return the YouTube link
            return `https://www.youtube.com/watch?v=${instructionalVideo.extvideoid}`;
        }

        // Return null if no instructional video is found
        return null;
    } catch (error) {
        console.error(`Failed to fetch instructional video for Game ID ${gameId}: ${error.response?.status || error.message}`);
        return null;
    }
}


// Helper function to add a delay
function wait(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

// Export the functions
module.exports = { createTrelloCard, getTrelloLists, getGameDetails, getGameDetailsCacheStatus };

