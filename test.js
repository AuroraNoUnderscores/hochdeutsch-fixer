// Rules-only tests (no model): every choice takes its default option.
// Run with `node test.js`, or open test.html in a browser.
const E = typeof require === 'function' ? require('./engine.js') : globalThis.HD_ENGINE;
const log = typeof document !== 'undefined'
  ? s => document.body.insertAdjacentText('beforeend', s + '\n')
  : console.log;

// [input, expected, mode, options] - mode defaults to neutral; options as convert takes them (context: the block around)
const cases = [
  // vocabulary and compounds
  ['Ich fahre mit dem Velo.', 'Ich fahre mit dem Fahrrad.'],
  ['Die Velos stehen auf dem Trottoir.', 'Die Fahrräder stehen auf dem Bürgersteig.'],
  ['Der Veloweg ist neu.', 'Der Radweg ist neu.'],
  ['Die Velostation beim Bahnhof.', 'Die Fahrradstation beim Bahnhof.'],
  ['Ein Elektrovelo kostet viel.', 'Ein Elektrofahrrad kostet viel.'],
  ['Velours ist ein Stoff.', 'Velours ist ein Stoff.'],
  ['Sie liegt im Kantonsspital.', 'Sie liegt im Kantonskrankenhaus.'],
  ['Das Hospital', 'Das Hospital'],
  ['Pouletbrust mit Rahm', 'Hähnchenbrust mit Sahne'],
  ['Der Rahmen bleibt.', 'Der Rahmen bleibt.'],
  ['pneumatisch und Pneuwechsel', 'pneumatisch und Reifenwechsel'],
  ['VELO', 'FAHRRAD'],

  // compounds: a last part too rare for the word lists, capitals, Swiss diminutives (issue 16)
  ['Pouletgeschnetzeltes mit Reis', 'Hähnchengeschnetzeltes mit Reis'],
  ['Rindsgeschnetzeltes', 'Rindergeschnetzeltes'],
  ['GYROS VOM POULET', 'GYROS VOM HÄHNCHEN'],
  ['POULETBRUST AN RAHMSAUCE', 'HÄHNCHENBRUST AN SAHNESAUCE'],
  ['NATELNUMMER', 'HANDYNUMMER'],
  ['Pouletflügeli und Pouletschenkeli', 'Hähnchenflügel und Hähnchenschenkel'],
  ['Pouletspiessli', 'Hähnchenspießchen'],
  ['Pouletbrüstli', 'Hähnchenbrüstchen'],
  ['Pouletnuggets', 'Pouletnuggets'],
  ['Offertory', 'Offertory'],

  // declension: gender, case and number after the swap
  ['Der Entscheid fällt morgen.', 'Die Entscheidung fällt morgen.'],
  ['Wir haben den Entscheid getroffen.', 'Wir haben die Entscheidung getroffen.'],
  ['Trotz des Entscheids bleibt alles offen.', 'Trotz der Entscheidung bleibt alles offen.'],
  ['Wir fahren mit den Velos.', 'Wir fahren mit den Fahrrädern.'],
  ['Der Preis des Velos ist hoch.', 'Der Preis des Fahrrads ist hoch.'],
  ['Das Tram kommt gleich.', 'Die Straßenbahn kommt gleich.'],
  ['Ich sitze im Tram.', 'Ich sitze in der Straßenbahn.'],
  ['Er steigt ins Tram.', 'Er steigt in die Straßenbahn.'],
  ['Ein wichtiger Entscheid', 'Eine wichtige Entscheidung'],
  ['Wegen des wichtigen Entscheids', 'Wegen der wichtigen Entscheidung'],
  ['Mein neues Velo', 'Mein neues Fahrrad'],
  ['Dieses alte Trottoir', 'Dieser alte Bürgersteig'],
  ['Der Entscheid, der gestern fiel, war knapp.', 'Die Entscheidung, die gestern fiel, war knapp.'],
  ['Das Billett, das ich kaufte', 'Die Fahrkarte, die ich kaufte'],
  ['Wir warten auf dem Perron.', 'Wir warten auf dem Bahnsteig.'],
  ['Sie kaufte ein Billett.', 'Sie kaufte eine Fahrkarte.'],
  ['Der Abwart öffnet die Tür.', 'Der Hausmeister öffnet die Tür.'],
  ['Er gab dem Buben ein Velo.', 'Er gab dem Jungen ein Fahrrad.'],

  // verbs
  ['Hier darf man nicht parkieren.', 'Hier darf man nicht parken.'],
  ['Er parkiert vor dem Haus.', 'Er parkt vor dem Haus.'],
  ['Er hat das Auto vor dem Haus parkiert.', 'Er hat das Auto vor dem Haus geparkt.'],
  ['Die parkierten Autos blockieren alles.', 'Die geparkten Autos blockieren alles.'],
  ['Grilliertes Gemüse', 'Gegrilltes Gemüse'],
  ['Ein Velofahrer ist verunfallt.', 'Ein Radfahrer ist verunglückt.'],

  // expanded Swiss lexicon: academia, transit/Fugen-s, household, culinary, idioms
  ['Die Kantonsschule beginnt nach den Sportferien.', 'Das Gymnasium beginnt nach den Winterferien.'],
  ['Der Wissenschafter kommt mit seiner Legi.', 'Der Wissenschaftler kommt mit seinem Studierendenausweis.'],
  ['Die Zugsverbindung fällt wegen eines Zugsausfalls aus.', 'Die Zugverbindung fällt wegen eines Zugausfalls aus.'],
  ['Er warf den Kehrichtsack in die Abwaschmaschine.', 'Er warf den Müllbeutel in die Spülmaschine.'],
  ['Sie isst Birchermüesli und einen Nussgipfel mit Kaffeerahm.', 'Sie isst Birchermüsli und ein Nusshörnchen mit Kaffeesahne.'],
  ['Das Fixleintuch und das Frottiertuch sind pflotschnass.', 'Das Spannbettlaken und das Handtuch sind klitschnass.'],
  ['Hoi zäme! Die Polizei war rasch auf Platz.', 'Hallo zusammen! Die Polizei war rasch vor Ort.'],
  ['Hoi zäme! Wir treffen uns im Vornherein.', 'Moin zusammen! Wir treffen uns von vornherein.', 'hamburg'],
  ['Der Schweinsbraten und die Gschwellti schmecken gut.', 'Der Schweinebraten und die Pellkartoffeln schmecken gut.'],
  ['Die Mietzinserhöhung kam in nützlicher Frist.', 'Die Mieterhöhung kam rechtzeitig.'],
  // guards: standard-German compounds, participles, sacks, and Austrian prose stay intact
  ['Der Schweinswal und die Schweinsohren im Schweinsleder.', 'Der Schweinswal und die Schweinsohren im Schweinsleder.'],
  ['Die aneinander stossenden Platten erzeugen Reibung.', 'Die aneinander stoßenden Platten erzeugen Reibung.'],
  ['Zement wird im 25-kg-Papiersack geliefert.', 'Zement wird im 25-kg-Papiersack geliefert.'],
  ['Im Jänner gibt es Erdäpfel, Marillen, Paradeiser und Schlagobers.', 'Im Jänner gibt es Erdäpfel, Marillen, Paradeiser und Schlagobers.'],

  // ß
  ['Das macht Spass!', 'Das macht Spaß!'],
  ['Grüsse aus der Bahnhofstrasse', 'Grüße aus der Bahnhofstraße'],
  ['Die Grösse und das Ausmass der Massnahme', 'Die Größe und das Ausmaß der Maßnahme'],
  ['Er weiss, dass das Wasser heiss ist.', 'Er weiß, dass das Wasser heiß ist.'],
  ['Der Beweisstück und das Hinweisschild', 'Der Beweisstück und das Hinweisschild'],
  ['Die Preissenkung für die Kreissäge', 'Die Preissenkung für die Kreissäge'],
  ['Er reisst den Reissverschluss auf.', 'Er reißt den Reißverschluss auf.'],
  ['Der Fluss, das Schloss, der Prozess, muss, dass', 'Der Fluss, das Schloss, der Prozess, muss, dass'],
  ['regelmässig, gemäss, schliesslich, draussen, ausserdem', 'regelmäßig, gemäß, schließlich, draußen, außerdem'],
  ['Der Fussball ist gross. Die Fussel', 'Der Fußball ist groß. Die Fussel'],
  ['Er sass im Estrich.', 'Er saß auf dem Dachboden.'],        // German keeps things on the attic

  // numbers, greetings, phrases
  ['Das kostet 1\'250\'000 Franken bzw. 3\'499.90 CHF.', 'Das kostet 1.250.000 Franken bzw. 3.499,90 CHF.'],
  ['Grüezi mitenand!', 'Hallo zusammen!'],                     // Moin is the Hamburg flavour only
  ['Grüezi, wie geht es?', 'Guten Tag, wie geht es?'],
  ['Grüezi mitenand!', 'Moin zusammen!', 'hamburg'],
  ['Grüss Gott, Herr Meier!', 'Grüß Gott, Herr Meier!'],
  ['Grüss dich!', 'Grüß dich!'],
  ['Grüss deine Familie von mir!', 'Grüße deine Familie von mir!'],
  ['Das kostet CHF 12.50 bzw. Fr. 3.– oder 12.50 Franken.', 'Das kostet CHF 12,50 bzw. Fr. 3,– oder 12,50 Franken.'],
  ['Am 12.05.2024 um 12.30 Uhr', 'Am 12.05.2024 um 12.30 Uhr'],

  // ambiguous words settled by the topic, without asking the model (ch.ch)
  ['Wie hoch sind die Bussen für zu schnelles Fahren?', 'Wie hoch sind die Bußen für zu schnelles Fahren?'],
  ['Sie müssen mit folgenden Bussen (in Franken) rechnen.', 'Sie müssen mit folgenden Bußen (in Franken) rechnen.'],
  ['Geldbusse oder Anzeige', 'Geldbuße oder Anzeige'],
  ['Die Ordnungsbusse beträgt 40 Franken.', 'Das Bußgeld beträgt 40 Franken.'],
  ['Die Bussen fahren ab dem Bahnhof im Halbstundentakt.', 'Die Bussen fahren ab dem Bahnhof im Halbstundentakt.'],

  // ss spellings the topic can settle without the model
  ['Der Schreiner nahm die Masse des Fensters.', 'Der Tischler nahm die Maße des Fensters.', 'hamburg'],
  ['Die Masse strömte nach dem Konzert auf die Strasse hinaus.', 'Die Masse strömte nach dem Konzert auf die Straße hinaus.'],

  // defaults without the model: choices keep the safe option
  ['Er musste eine Busse zahlen.', 'Er musste eine Buße zahlen.'], // "zahlen" is a cue
  ['Die Busse war hoch.', 'Die Busse war hoch.'],                        // no cue: model decides
  ['Die Masse des Zimmers', 'Die Maße des Zimmers'], // "Zimmer" is a cue
  ['Wir zügeln morgen nach Bern.', 'Wir zügeln morgen nach Bern.'],

  // things referring back to a noun whose gender changed
  ['Der Entscheid ist gefallen. Er war knapp.', 'Die Entscheidung ist gefallen. Sie war knapp.'],
  ['Das Tram kommt. Es ist voll.', 'Die Straßenbahn kommt. Sie ist voll.'],
  ['Ich nehme das Tram. Ich mag es.', 'Ich nehme die Straßenbahn. Ich mag es.'], // only a pronoun that opens the next sentence is rewritten
  ['Das Tram kam. Es regnet seit gestern.', 'Die Straßenbahn kam. Es regnet seit gestern.'],
  ['Der Entscheid kam. Der Richter sagte, er sei knapp.', 'Die Entscheidung kam. Der Richter sagte, er sei knapp.'],
  ['Das Velo ist weg. Es war teuer.', 'Das Fahrrad ist weg. Es war teuer.'],
  ['Auf dem Trottoir parkieren ist verboten; es droht eine Busse.', 'Auf dem Bürgersteig parken ist verboten; es droht eine Buße.'],

  // text about words, not using them: left exactly as it is (verstaendlich.ch)
  ['Sowohl Mass (1) wie auch Masse (2) werden in der Mehrzahl zu Massen.',
   'Sowohl Mass (1) wie auch Masse (2) werden in der Mehrzahl zu Massen.'],
  ['Verantwortlich für diese Doppeldeutigkeit ist das Wort Massen.',
   'Verantwortlich für diese Doppeldeutigkeit ist das Wort Massen.'],
  ['In der Schweiz sagt man Velo, in Deutschland Fahrrad.',
   'In der Schweiz sagt man Velo, in Deutschland Fahrrad.'],
  ['Zur Rechtschreibung: Man schreibt Strasse in der Schweiz ohne ß.',
   'Zur Rechtschreibung: Man schreibt Strasse in der Schweiz ohne ß.'],
  ['Er stellte das Velo an die Strasse.', 'Er stellte das Fahrrad an die Straße.'], // one weak cue is not enough
  ['Der Neulenker parkiert sein Auto.', 'Der Fahranfänger parkt sein Auto.'],
  ['Das Auto muss parkiert sein.', 'Das Auto muss geparkt sein.'],
  // addresses are not text
  ['Kontakt: peter.weiss@bluewin.ch, www.gross-ag.ch, strasse.ch, an der Strasse.', 'Kontakt: peter.weiss@bluewin.ch, www.gross-ag.ch, strasse.ch, an der Straße.'],
  // adjectives in a list all agree with the new noun
  ['Ein grosser, wichtiger Entscheid ist gefallen.', 'Eine große, wichtige Entscheidung ist gefallen.'],
  ['Ein guter und wichtiger Entscheid.', 'Eine gute und wichtige Entscheidung.'],
  ['Mit einem klaren, schnellen Entscheid.', 'Mit einer klaren, schnellen Entscheidung.'],
  ['Ein alter, müder Mann und eine Offerte.', 'Ein alter, müder Mann und ein Angebot.'],
  // opening hours, dates, ranks, decimals, the polite Ihr, German words with a Swiss one inside
  ['Mo.-Fr. 08.00-12.00', 'Mo.-Fr. 08.00-12.00'],
  ['Fr. 25.12.2026', 'Fr. 25.12.2026'],
  ['Fr. 19.30 Uhr', 'Fr. 19.30 Uhr'],
  ['Do. 08.00-12.00 Fr. 08.00-17.00', 'Do. 08.00-12.00 Fr. 08.00-17.00'],
  ['Das kostet Fr. 12.50.', 'Das kostet Fr. 12,50.'],
  ['rund Fr. 12.50 pro Person', 'rund Fr. 12,50 pro Person'],
  ['Eintritt: Erwachsene Fr. 25.00, Kinder Fr. 12.50', 'Eintritt: Erwachsene Fr. 25,00, Kinder Fr. 12,50'],
  ['Der Preis beträgt 12.50 Franken.', 'Der Preis beträgt 12,50 Franken.'],
  ['Mit Ihrer Offerte sind wir einverstanden.', 'Mit Ihrem Angebot sind wir einverstanden.'],
  ['Wir warten auf Ihre Offerte.', 'Wir warten auf Ihr Angebot.'],
  ['Er wartet auf ihre Offerte.', 'Er wartet auf ihr Angebot.'],
  ['Der FCB liegt auf Platz 3 der Tabelle.', 'Der FCB liegt auf Platz 3 der Tabelle.'],
  ['Wir reparieren auf Platz.', 'Wir reparieren vor Ort.'],
  ['Er verhielt sich abwartend.', 'Er verhielt sich abwartend.'],
  ['Der Abwart putzt.', 'Der Hausmeister putzt.'],
  ['Der Tempel der Göttin steht noch.', 'Der Tempel der Göttin steht noch.'],
  ['Beim Untersuchen der Probe fiel es auf.', 'Beim Untersuchen der Probe fiel es auf.'],
  ['Die Zugsicherung versagte.', 'Die Zugsicherung versagte.'],
  ['Der Zugsverkehr ist unterbrochen.', 'Der Zugverkehr ist unterbrochen.'],
  ['Die Kommission wird von Frau Meier präsidiert.', 'Die Kommission wird von Frau Meier präsidiert.'],
  ['Das Gericht sistiert das Verfahren.', 'Das Gericht sistiert das Verfahren.'],
  ['Währenddem die Kinder spielten, kochte er.', 'Während die Kinder spielten, kochte er.'],
  ['Die Masse beträgt 1\'234.567 kg.', 'Die Masse beträgt 1.234,567 kg.'],
  ['Es kostet 1\'234.50 Franken.', 'Es kostet 1.234,50 Franken.'],
  ['Das Velo nennt man in Deutschland Fahrrad.', 'Das Velo nennt man in Deutschland Fahrrad.'],
  ['Wasser nennt man polar; die Gefässe sind gross.', 'Wasser nennt man polar; die Gefäße sind groß.'],
  ['Alle offenen Pendenzen sind erledigt.', 'Alle offenen Aufgaben sind erledigt.'],
  ['Die Pendenzen sind erledigt.', 'Die offenen Aufgaben sind erledigt.'],
  ['Das Tram, dessen Türen klemmen, fährt nicht.', 'Die Straßenbahn, deren Türen klemmen, fährt nicht.'],
  ['Der Mann, dessen Velo gestohlen wurde, klagt.', 'Der Mann, dessen Fahrrad gestohlen wurde, klagt.'],
  ['Das Wort «Strasse» kommt aus dem Lateinischen.', 'Das Wort «Strasse» kommt aus dem Lateinischen.'],
  ['Der Begriff Spital ist in der Schweiz üblich.', 'Der Begriff Spital ist in der Schweiz üblich.'],
  ['Das Wort gross schreibt man in der Schweiz mit ss.', 'Das Wort gross schreibt man in der Schweiz mit ss.'],
  ['Parkieren sagt man in Zürich.', 'Parkieren sagt man in Zürich.'],
  ['Velo ist das Wort für Fahrrad.', 'Velo ist das Wort für Fahrrad.'],
  // the same phrases with no such word mentioned: ordinary (textbook) prose
  ['Diese Grösse nennt man Enthalpie, das heisst Wärmeinhalt.', 'Diese Größe nennt man Enthalpie, das heißt Wärmeinhalt.'],
  ['Der Begriff Isotop heisst wörtlich gleicher Ort.', 'Der Begriff Isotop heißt wörtlich gleicher Ort.'],
  ['In dieser Schreibweise ist die Grösse gross.', 'In dieser Schreibweise ist die Größe groß.'],
  ['Er schrieb «Velo» an die Tafel und fuhr mit dem Velo davon.',
   'Er schrieb «Velo» an die Tafel und fuhr mit dem Fahrrad davon.'],
  ['Masse und Maße sind zwei Wörter.', 'Masse und Maße sind zwei Wörter.'],

  // Swiss grammar
  ['Ich bin die ganze Vorlesung gesessen.', 'Ich habe die ganze Vorlesung gesessen.'],
  ['Er ist stundenlang gestanden.', 'Er hat stundenlang gestanden.'],
  ['Es hat gestern geregnet.', 'Es hat gestern geregnet.'],           // perfect, not existential
  ['Sie hat es eilig.', 'Sie hat es eilig.'],                         // "sie" is the subject
  ['Er hat es mir gegeben.', 'Er hat es mir gegeben.'],
  ['Es hat noch viele Leute hier.', 'Es gibt noch viele Leute hier.'],
  ['Der Kollege, wo mir hilft, ist krank.', 'Der Kollege, der mir hilft, ist krank.'],
  ['Die Stadt, wo ich wohne, ist klein.', 'Die Stadt, wo ich wohne, ist klein.'], // a place keeps "wo"
  ['Es gibt Durchbrüche in der mathematischen Forschung, wo neue Sätze gefunden wurden.', 'Es gibt Durchbrüche in der mathematischen Forschung, wo neue Sätze gefunden wurden.'], // in a place the noun names
  ['Ich warte auf den Kollegen, wo mir hilft.', 'Ich warte auf den Kollegen, der mir hilft.'], // "auf den": not a place
  ['Er hat Erfolg in der Firma, wo er arbeitet.', 'Er hat Erfolg in der Firma, wo er arbeitet.'], // a subject of its own: a place
  ['Ich wohne bei einer Familie, wo sehr nett ist.', 'Ich wohne bei einer Familie, die sehr nett ist.'], // no subject: "wo" is it
  ['Er sitzt neben dem Mann, wo gestern angerufen hat.', 'Er sitzt neben dem Mann, der gestern angerufen hat.'],
  ['Ich stehe vor dem Lehrer, wo mich am Montag geprüft hat.', 'Ich stehe vor dem Lehrer, der mich am Montag geprüft hat.'], // "am Montag" is no subject
  ['Er hat ein Ass im Ärmel.', 'Er hat ein Ass im Ärmel.'],
  ['Ich ass zu viel.', 'Ich aß zu viel.'],
  ['Sie sass auf seinem Schoss.', 'Sie saß auf seinem Schoß.'],
  ['Der Torhüter schoss daneben.', 'Der Torhüter schoss daneben.'],

  // found on real .ch pages (dev/swiss.html)
  ['Die grosse Offerte kam gestern.', 'Das große Angebot kam gestern.'],       // an ss-adjective broke agreement
  ['Der grosse Entscheid fiel gestern.', 'Die große Entscheidung fiel gestern.'],
  ['Diese Dienstleistung kann in der Offerte enthalten sein.', 'Diese Dienstleistung kann im Angebot enthalten sein.'],
  ['Wir gehen zu der Beiz.', 'Wir gehen zu der Kneipe.'],                    // the writer chose "zu der" over "zur"
  ['Das berühmte Sasara-Tram kommt.', 'Die berühmte Sasara-Straßenbahn kommt.'],
  ['Den Töff-Crack kennt jeder.', 'Den Motorrad-Crack kennt jeder.'],        // the last part decides the article
  ['Welche Eigenschaften braucht eine MaturandIn?', 'Welche Eigenschaften braucht eine MaturandIn?'],
  ['Die Frau trägt einen kleinen Bub über das Trottoir.', 'Die Frau trägt einen kleinen Jungen über den Bürgersteig.'],
  ['Die Frau trägt einen kleinen Bub auf dem Arm.', 'Die Frau trägt einen kleinen Bub auf dem Arm.'], // nothing Swiss: German usage
  ['zur eidgenössisch anerkannten gymnasialen Maturität', 'zum eidgenössisch anerkannten gymnasialen Abitur'],
  ['mit einer gut bestandenen Matura', 'mit einem gut bestandenen Abitur'],
  ['Wir stellen die Kisten in den Estrich.', 'Wir stellen die Kisten auf den Dachboden.'],
  ['Lauch und Rüebli dazugeben.', 'Lauch und Karotten dazugeben.'],          // no article: plural
  ['Die Stadt ist sehr velofreundlich.', 'Die Stadt ist sehr fahrradfreundlich.'],
  ['Das Auto muss hier parkiert werden.', 'Das Auto muss hier geparkt werden.'],
  ['Er sagt, dass er falsch parkiert hat.', 'Er sagt, dass er falsch geparkt hat.'],
  ['Er hat das Auto, das rot ist, parkiert.', 'Er hat das Auto, das rot ist, geparkt.'],
  ['Er ist müde, weil er schlecht parkiert.', 'Er ist müde, weil er schlecht parkt.'],
  ['Er hat gesagt, er parkiert hier.', 'Er hat gesagt, er parkt hier.'],
  ['Wegen dem Entscheid ärgert er sich.', 'Wegen der Entscheidung ärgert er sich.'], // "er" is a person
  ['Der Entscheid fiel und er war knapp.', 'Die Entscheidung fiel und sie war knapp.'],
  ['Das Hotel ist ruhig gelegen.', 'Das Hotel ist ruhig gelegen.'],          // an adjective: model decides, default kept
  ['Ich bin pressiert.', 'Ich bin in Eile.'],
  ['Bist du pressiert?', 'Bist du in Eile?'],
  ['Es pressiert.', 'Es eilt.'],
  ['Die Tagesmutter, wo ich kenne, ist nett.', 'Die Tagesmutter, die ich kenne, ist nett.'],
  ['Er erstellt eine faire Offerte, die Sie überraschen wird.', 'Er erstellt ein faires Angebot, das Sie überraschen wird.'], // "Sie" is the reader
  ['Wir bauen das Tram- und Busangebot aus.', 'Wir bauen das Straßenbahn- und Busangebot aus.'],
  ['Falls das soeben gekaufte Billett fehlt', 'Falls die soeben gekaufte Fahrkarte fehlt'],
  ['mit Verweis auf das Messerstecher-Inserat', 'mit Verweis auf die Messerstecher-Anzeige'],
  ['Er wurde Vater eines Buben und eines Meitli.', 'Er wurde Vater eines Jungen und eines Mädchens.'],
  ['Wir erstellen eine auf Sie zugeschnittene Offerte.', 'Wir erstellen ein auf Sie zugeschnittenes Angebot.'],
  ['Die auf dem Tisch liegende Offerte ist neu.', 'Das auf dem Tisch liegende Angebot ist neu.'],
  ['Ein Curry kostet 8.90 EUR.', 'Ein Curry kostet 8,90 EUR.'],
  // words found by measurement on .ch pages
  ['Gemäss Medienmitteilung wurde der Gemeindepräsident Ende Jahr pensioniert.', 'Gemäß Pressemitteilung wurde der Bürgermeister Ende des Jahres pensioniert.'],
  ['Die Lehrpersonen der Primarschule treffen sich im Schulzimmer.', 'Die Lehrkräfte der Grundschule treffen sich im Klassenzimmer.'],
  ['Die Baubewilligung wurde nach einer Einsprache erteilt.', 'Die Baugenehmigung wurde nach einem Einspruch erteilt.'],
  ['Wir haben eine Reservation für heute.', 'Wir haben eine Reservierung für heute.'],
  ['Auf 20 Hektaren wachsen Reben.', 'Auf 20 Hektar wachsen Reben.'],
  ['Resp. die Anmeldung ist bis anhin nicht aufgeschaltet.', 'Bzw. die Anmeldung ist bisher nicht freigeschaltet.'],
  ['Wir suchen eine Zügelfirma für den Zügeltermin.', 'Wir suchen eine Umzugsfirma für den Umzugstermin.'],
  ['Die Rahmsauce und die Rahmenbedingungen', 'Die Sahnesauce und die Rahmenbedingungen'],
  ['Von den Peperoni die Kerne entfernen, mit Rahm servieren.', 'Von den Paprika die Kerne entfernen, mit Sahne servieren.'], // no dative -n after a vowel
  ['Von den Peperoni die Kerne entfernen.', 'Von den Peperoni die Kerne entfernen.'], // nothing Swiss: German usage
  ['Von den scharfen Peperoni die Kerne entfernen.', 'Von den scharfen Peperoni die Kerne entfernen.'], // chili: German too
  ['Die Storen sind kaputt.', 'Die Jalousien sind kaputt.'],
  ['Im App Store gibt es den Store nicht.', 'Im App Store gibt es den Store nicht.'],      // a shop unless it says blind
  ['Die Koffer sind im Estrich verstaut.', 'Die Koffer sind auf dem Dachboden verstaut.'],
  ['Die Risse im Estrich muss der Estrichleger ausbessern.', 'Die Risse im Estrich muss der Estrichleger ausbessern.'], // screed
  ['Der Estrich im Wohnzimmer ist frisch und muss noch trocknen.', 'Der Estrich im Wohnzimmer ist frisch und muss noch trocknen.'],
  ['Auf den Zementestrich kommen 8 cm Estrich.', 'Auf den Zementestrich kommen 8 cm Estrich.'],
  // the liturgy: the priest's hand-washing and the Mass
  ['Nach der Gabenbereitung folgt das Lavabo.', 'Nach der Gabenbereitung folgt das Lavabo.'],
  ['Das Lavabo im Bad ist neu.', 'Das Waschbecken im Bad ist neu.'],
  ['We went to Catholic Mass on Sunday.', 'We went to Catholic Mass on Sunday.'],
  ['Wir gingen am Sonntag in die Catholic Mass.', 'Wir gingen am Sonntag in die Catholic Mass.'],
  ['Sunday Mass', 'Sunday Mass'],
  ['Das richtige Mass finden.', 'Das richtige Maß finden.'],
  ['Das Offertorium folgt.', 'Das Offertorium folgt.'],
  ['The offertory hymn', 'The offertory hymn'],
  // English, French, Italian: inside German text too
  ['That was a long-ass tunnel.', 'That was a long-ass tunnel.'],
  ['Ein long-ass Tunnel.', 'Ein long-ass Tunnel.'],
  ['Le vélo est dans le garage.', 'Le vélo est dans le garage.'],
  ['Il lavabo è rotto.', 'Il lavabo è rotto.'],
  ['Merci vielmal für das Velo.', 'Danke vielmals für das Fahrrad.'],
  // a word German also uses, in text with nothing Swiss about it
  ['Der Estrich im Neubau muss trocknen.', 'Der Estrich im Neubau muss trocknen.'],
  ['Der Estrich im Neubau muss trocknen, bevor die Plattenleger kommen.', 'Der Estrich im Neubau muss trocknen, bevor die Fliesenleger kommen.'],
  // both kinds of cue: the nearer one decides (in Swiss text, where the cues are asked)
  ['Im Keller wurde ein neuer Estrich gegossen.', 'Im Keller wurde ein neuer Estrich gegossen.', 'neutral', { swiss: true }],
  ['Die Kisten aus dem Keller kommen in den Estrich.', 'Die Kisten aus dem Keller kommen auf den Dachboden.', 'neutral', { swiss: true }],
  ['Auf dem Estrich liegt Laminat.', 'Auf dem Estrich liegt Laminat.', 'neutral', { swiss: true }],
  // one Swiss sign on a long German page (an address in the footer) is not a Swiss page
  ['Welcher Estrich ist der richtige für mein Haus?', 'Welcher Estrich ist der richtige für mein Haus?', 'neutral',
    { context: 'Wir sind Ihr Fachbetrieb aus der Region. Seit über zwanzig Jahren beraten wir private Kunden und Unternehmen in der ganzen Region. Unser Team plant mit Ihnen gemeinsam und kümmert sich um alles von der Beratung bis zur Übergabe. Besuchen Sie uns: Hauptstrasse 12, 80331 München.' }],
  ['Er sagte: "I was so happy with the class." Dann ass er.', 'Er sagte: "I was so happy with the class." Dann aß er.'],
  ['Lade die App im Google Play Store herunter.', 'Lade die App im Google Play Store herunter.'],
  // a Swiss word or ss before English words is part of them; after one, or in a compound, it is not
  ['Die Gross margin ist hoch.', 'Die Gross margin ist hoch.'],
  // English words on a German stem keep their ss
  ['Das war grossly unfair.', 'Das war grossly unfair.'],
  ['Sie ist fussy und gross.', 'Sie ist fussy und groß.'],
  ['Die Grossmutter ist grossartig.', 'Die Großmutter ist großartig.'],
  ['Wir spielen Mass Effect.', 'Wir spielen Mass Effect.'],
  ['Der Store locator hilft.', 'Der Store locator hilft.'],
  ['Er macht eine faire Offerte.', 'Er macht ein faires Angebot.'],
  ['Das Mass Bier ist gross.', 'Das Maß Bier ist groß.'],
  // an English paragraph in a German page is read as itself, sentence by sentence
  ['Then of course there are so called historians, like the man you mentioned over the phone, Ed. K. Gross etc.',
    'Then of course there are so called historians, like the man you mentioned over the phone, Ed. K. Gross etc.', 'neutral',
    { context: 'Die Gemeinde informiert über die neuen Öffnungszeiten der Verwaltung und die Termine im kommenden Monat.' }],

  // a Swiss word does not make English, French or Italian German: the words around it decide
  ['Our trip: Zürich to Bern by Velo, then a Poulet lunch.', 'Our trip: Zürich to Bern by Velo, then a Poulet lunch.'],
  ['The bathroom has a lavabo and a shower.', 'The bathroom has a lavabo and a shower.'],
  ['That was a big ass Velo.', 'That was a big ass Velo.'],
  ['Le lavabo est dans la salle de bain.', 'Le lavabo est dans la salle de bain.'],
  // one word of a text (a link, a table cell, an italic word) goes with its block
  ['Lavabo', 'Lavabo', 'neutral', { context: 'Bathroom fittings: ceramic, white, sixty centimetres wide, with a mirror cabinet above it.' }],
  ['ass', 'ass', 'neutral', { context: 'We drove through the Gotthard and it was a long ass tunnel, honestly took forever.' }],
  ['Lavabo', 'Waschbecken', 'neutral', { context: 'Im Badezimmer gibt es eine Dusche, ein WC und einen Spiegelschrank.' }],
  // the rite, and Latin quoting it (issue 11)
  ['Lavabo inter innocentes manus meas…', 'Lavabo inter innocentes manus meas…'],
  ['Im Mittelalter lässt sich ein Lavabo parallel zur Übertragung der Gaben nachweisen.', 'Im Mittelalter lässt sich ein Lavabo parallel zur Übertragung der Gaben nachweisen.', 'neutral',
    { context: 'Lavabo (von lateinisch lavare, „waschen“) bezeichnet den Ritus der symbolischen Händewaschung des Priesters in der Heiligen Messe.' }],
  ['Das Lavabo ist kaputt.', 'Das Waschbecken ist kaputt.'],

  // agreement without an article, and around adverbs
  ['Antrag und Umschreibung Führerausweises', 'Antrag und Umschreibung Führerscheins'],
  ['die daraus folgende Limite', 'das daraus folgende Limit'],
  ['verbindliche Offerte von einem Partner', 'verbindliches Angebot von einem Partner'],
  ['Grosse Offerte für alle', 'Großes Angebot für alle'],
  ['Nach zwei Jahren pandemiebedingtem Unterbruch', 'Nach zwei Jahren pandemiebedingter Unterbrechung'],
  ['Das Rezept für eine mal etwas andere Wähe.', 'Das Rezept für einen mal etwas anderen Blechkuchen.'],
  ['Wir senden Offerten an alle.', 'Wir senden Angebote an alle.'],
  ['Mit seinem Übernamen war er bekannt.', 'Mit seinem Spitznamen war er bekannt.'],
  ['die Beurteilung des Anfangsmietzinses', 'die Beurteilung der Anfangsmiete'],
  ['Der Neulenker muss vorsichtig fahren.', 'Der Fahranfänger muss vorsichtig fahren.'],
  ['Für Neulenkerinnen gilt eine Probezeit.', 'Für Fahranfängerinnen gilt eine Probezeit.'],

  // compounds with culinary loanwords, linking elements, and English exclusions
  ['Pouletfilet mit Rahmspinat', 'Hähnchenfilet mit Sahnespinat'],
  ['POULETFILET', 'HÄHNCHENFILET'],
  ['Rindsfilet und Pouletkeulen', 'Rinderfilet und Hähnchenkeulen'],
  ['Die Offertenanfrage kam pünktlich.', 'Die Angebotsanfrage kam pünktlich.'],
  ['Die Tramway fährt durch die Stadt.', 'Die Tramway fährt durch die Stadt.'],

  // Hamburg mode
  ['Ich kaufe zwei Weggli.', 'Ich kaufe zwei Rundstücke.', 'hamburg'],
  ['Am Samstag sind die Brötchen frisch.', 'Am Sonnabend sind die Rundstücke frisch.', 'hamburg'],
  ['Das Meitli isst ein Guetzli.', 'Die Deern isst ein Keks.', 'hamburg'], // acc "einen" needs the model
  ['Wir essen Znacht beim Metzger.', 'Wir essen Abendbrot beim Schlachter.', 'hamburg'],
  ['Grüezi! Guten Tag!', 'Moin! Moin!', 'hamburg'],
  ['Der Schreiner kommt am Samstagmorgen.', 'Der Tischler kommt am Sonnabendmorgen.', 'hamburg'],
  ['Sie schwatzt mit dem Bub.', 'Sie schnackt mit dem Jung.', 'hamburg'],
  ['Ein herziges Rüebli', 'Eine putzige Wurzel', 'hamburg'],
];

let fail = 0;
for (const [input, want, mode = 'neutral', options = {}] of cases) {
  const got = E.convert(input, { mode, ...options }).text;
  if (got !== want) { fail++; log(`FAIL [${mode}]\n  in:   ${input}\n  want: ${want}\n  got:  ${got}`); }
}
// the model reads a text in capitals as it reads ordinary text: capitalised
// ("POULET" is a place to it, "Poulet" is not), every offset where it was
let total = cases.length;
for (const [input, want] of [['GYROS VOM POULET', 'Gyros Vom Poulet'], ['Die SBB fahren', 'Die SBB fahren'],
                             ['Mit dem VELO fahren', 'Mit dem Velo fahren']]) {
  total++;
  let seen = input;   // nothing to ask: nothing sent
  const r = E.convert(input, { mode: 'neutral' });
  E.resolve(r.pieces, jobs => { seen = jobs.find(j => j.type === 'eszett')?.text ?? input; return Promise.resolve(null); });
  if (seen !== want) { fail++; log(`FAIL model text\n  in:   ${input}\n  want: ${want}\n  got:  ${seen}`); }
}
// a greeting opening a sentence is not sent to the model as a possible name
// ("Grüezi! Ich habe mein Velo …" was a place to it at 0.89); inside a name it is
for (const [input, mode, want] of [['Grüezi! Ich habe mein Velo auf dem Trottoir parkiert.', 'hamburg', false],
                                   ['GRÜEZI! Ich habe mein Velo auf dem Trottoir parkiert.', 'neutral', false],
                                   ['Hoi, wie geht es?', 'neutral', false],
                                   ['Wir trinken einen Kaffee im Café Grüezi.', 'neutral', true],
                                   ['Wir trinken einen Kaffee im CAFÉ GRÜEZI.', 'neutral', true]]) {
  total++;
  const word = input.match(/Grüezi|Hoi/i)[0];
  const asked = E.convert(input, { mode }).pieces.some(p => typeof p === 'object' && p.name && p.orig?.includes(word));
  if (asked !== want) { fail++; log(`FAIL name check for "${word}"\n  in:   ${input}\n  want: ${want}\n  got:  ${asked}`); }
}
// Issue #17: grammatical and physics-context "Masse" stays "Masse" even if the model leans "Maße",
// while genuine "Maße" (dimensions or dative singular "in hohem Maße") stays open to become "Maße".
for (const [input, wantText, wantFixed] of [
  ['a) Ein Teilchen mit Masse m befinde sich in einem zweidimensionalen Raum der Länge L.',
   'a) Ein Teilchen mit Masse m befinde sich in einem zweidimensionalen Raum der Länge L.', true],
  ['Die Masse des Teilchens wird gemessen.', 'Die Masse des Teilchens wird gemessen.', true],
  ['Die Masse des Autos beträgt 1500 kg.', 'Die Masse des Autos beträgt 1500 kg.', true],
  ['Dabei ist die Masse des Autos konstant.', 'Dabei ist die Masse des Autos konstant.', true],
  ['Ein Körper mit einer Masse von 5 kg.', 'Ein Körper mit einer Masse von 5 kg.', true],
  ['Ein Körper mit konstanter Masse im Raum.', 'Ein Körper mit konstanter Masse im Raum.', true],
  ['Die Masse des Autos sind 4,5 m mal 1,8 m.', 'Die Masse des Autos sind 4,5 m mal 1,8 m.', false],
  ['Die Masse des Autos sind 450 cm mal 180 cm.', 'Die Maße des Autos sind 450 cm mal 180 cm.', false],
  ['In hohem Masse hängt das Ergebnis davon ab.', 'In hohem Masse hängt das Ergebnis davon ab.', false],
  ['Mit gleichem Masse wird gemessen.', 'Mit gleichem Maße wird gemessen.', false],
  ['Zu einem gewissen Masse stimmt das.', 'Zu einem gewissen Masse stimmt das.', false],
]) {
  total++;
  const r = E.convert(input, { mode: 'neutral' });
  const piece = r.pieces.find(p => typeof p === 'object' && p.kind === 'eszett' && p.word === 'Masse');
  const gotFixed = !!piece?.fixed;
  if (r.text !== wantText || gotFixed !== wantFixed) {
    fail++;
    log(`FAIL Masse check\n  in:   ${input}\n  want: ${wantText} (fixed=${wantFixed})\n  got:  ${r.text} (fixed=${gotFixed})`);
  }
}
log(`${total - fail}/${total} passed`);
if (typeof process !== 'undefined') process.exit(fail ? 1 : 0);
