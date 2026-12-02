// Pilot actions in sources.lock.json (game 1.7, 30 client frames per second).
// Steps use the in-chain AllowNext frame + 1 (exclusive + 1 for an open chain)
// and preceding hit stops. Other skills use the separate exclusive window.
// Enhanced steps use the 97-frame period in the reference timing profile.
// Finisher shares come from BreakingAttackCalculation, including repeated hits.
// Basic hit groups expand each timing anchor into landed components on one
// target.
export const actionProfiles = {
  chr_0004_pelica: {
    comboTriggers: [{event:'finalStrike',source:'controlled'}],
    basicSteps: [17/30,19/30,27/30,55/30],
    basicExclusive: [16/30,23/30,30/30,44/30],
    diveRecoveryFrames:21,finisherShares:[1]
  },
  chr_0028_wulfa: {
    comboTriggers: [{event:'vulnerableAndInflicted'}],
    basicSteps: [.3633,.5234,.6233,1.3333,1.7834],
    basicExclusive: [16/30,21/30,26/30,41/30,1.7834],
    basicShares: [1,.5,.5,.2,1],
    diveRecoveryFrames:21,finisherShares:[.1,.1,.8],
    thrustFrames:[63,65,66,69,71,74,75,77,78,80,83,84,87,88,90,92,94,96,97,99,102,103,106,108,111]
  },
  chr_0006_wolfgd: {
    comboTriggers: [{event:'inflictionApplied'}],
    diveRecoveryFrames: 21,
    basicSteps: [0.83333,0.8,1.1,1.76667],
    basicExclusive: [1.03333,1.2,1.76667,1.76667],
    finisherShares: [1]
  },
  chr_0011_seraph: {
    comboTriggers: [{event:'crystalDepleted', source:'self'}],
    diveRecoveryFrames: 13,
    basicSteps: [0.46667,0.6,0.5,0.73333,1.13333],
    basicExclusive: [0.5,0.7,0.5,0.83333,1.13333],
    finisherShares: [1]
  },
  chr_0013_aglina: {
    comboTriggers: [{event:'reactionApplied'}],
    diveRecoveryFrames: 21,
    basicSteps: [0.63333,0.76667,0.8,1.36667],
    basicExclusive: [1.03333,1.03333,1.3,1.7],
    finisherShares: [0.05,0.05,0.05,0.05,0.05,0.05,0.7]
  },
  chr_0016_laevat: {
    comboTriggers: [{event:'reactionApplied', reaction:'연소'}, {event:'reactionApplied', reaction:'부식'}],
    diveRecoveryFrames: 14,
    comboFormPause: 58/30,
    basicSteps: [0.39967,0.64667,0.48333,0.81667,1.16667],
    basicExclusive: [0.59967,0.94667,0.81667,1.25,1.43333],
    ultimateSteps: [0.6,0.93333,0.5,1.2],
    ultimateHits: [[0.4],[0.33333,0.7],[0.3],[0.73333,0.86667]],
    finisherShares: [0.2,0.8]
  },
  chr_0017_yvonne: {
    comboTriggers: [{event:'finalStrike', source:'controlled', frozenBefore:true}],
    diveRecoveryFrames: 21,
    basicExclusive: [0.7,0.7,0.73333,0.86667,1.26667],
    finisherShares: [0.1,0.9]
  },
  chr_0025_ardelia: {
    comboTriggers: [{event:'finalStrike', source:'controlled', inflictionAfter:null, vulnerableAfter:false}],
    diveRecoveryFrames: 23,
    basicSteps: [0.4,0.7,1.53333,1.7],
    basicExclusive: [0.53333,0.9,1.6,1.7],
    finisherShares: [0.1,0.05,0.05,0.05,0.05,0.05,0.05,0.05,0.05,0.05,0.05,0.4],
    finisherHits: [0.6,0.7,0.81,0.92,1.03,1.14,1.25,1.36,1.47,1.58,1.69,1.9]
  },
  chr_0027_tangtang: {
    basicHitGroups: {
      2: [{key:'atk_scale_1'}, {key:'atk_scale_2'}],
      3: [{key:'atk_scale_1', count:5, interval:2/30}, {key:'atk_scale_2', count:2}, {key:'atk_scale_2', count:2}],
      4: [{key:'atk_scale_1'}, {key:'atk_scale_1'}, {key:'atk_scale_2'}]
    },
    comboTriggers: [{event:'inflictionApplied', element:'Cryo'}, {event:'artsBurst'}],
    diveRecoveryFrames: 16,
    basicSteps: [0.26667,0.63333,0.9,0.83333,1.23333],
    basicExclusive: [0.53333,0.63333,1.03333,0.96667,1.23333],
    finisherShares: [0.3,0.7]
  },
  chr_0033_camille: {
    basicHitGroups: {
      1: [{key:'atk_scale_1'}, {key:'atk_scale_2'}],
      2: [{key:'atk_scale_1'}, {key:'atk_scale_2'}],
      3: [{key:'atk_scale', count:4, interval:1/30}],
      4: [{key:'atk_scale_1'}, {key:'atk_scale_2', count:7, interval:2/30}]
    },
    comboTriggers: [{event:'inflictionConsumed', element:'Heat'}],
    diveRecoveryFrames: 16,
    pursuitSlowdowns: [[0,0.9],[52/30+0.26,0.5]],
    basicSteps: [0.51333,0.59933,0.50667,0.76667,1.65],
    basicExclusive: [0.54667,0.73267,0.70667,1,1.65],
    finisherShares: [0.1,0.05,0.05,0.05,0.05,0.05,0.65]
  }
};
